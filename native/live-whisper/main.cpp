#include "whisper.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <string>
#include <sys/resource.h>
#include <thread>
#include <vector>

namespace {
constexpr uint8_t FRAME_START = 1;
constexpr uint8_t FRAME_AUDIO = 2;
constexpr uint8_t FRAME_STOP = 3;
constexpr uint8_t FRAME_CANCEL = 4;
constexpr uint8_t EVENT_READY = 128;
constexpr uint8_t EVENT_PARTIAL = 129;
constexpr uint8_t EVENT_FINAL = 130;
constexpr uint8_t EVENT_COMPLETE = 131;
constexpr uint8_t EVENT_ERROR = 132;
constexpr uint8_t EVENT_CANCELLED = 133;
constexpr uint32_t MAX_AUDIO_PAYLOAD = 8 + 16000 * 4;
constexpr uint32_t MAX_START_PAYLOAD = 4096;
constexpr size_t SAMPLE_RATE = 16000;
constexpr size_t WINDOW_SAMPLES = 10 * SAMPLE_RATE;
constexpr size_t MAX_SAMPLES = 30 * SAMPLE_RATE;
constexpr size_t STEP_SAMPLES = 3 * SAMPLE_RATE;
constexpr int64_t KEEP_MS = 1500;

double timevalMs(const timeval & value) {
    return static_cast<double>(value.tv_sec) * 1000.0
        + static_cast<double>(value.tv_usec) / 1000.0;
}

bool readExact(char * target, size_t size) {
    std::cin.read(target, static_cast<std::streamsize>(size));
    return static_cast<size_t>(std::cin.gcount()) == size;
}

uint32_t readU32(const char * bytes) {
    return static_cast<uint8_t>(bytes[0])
        | (static_cast<uint32_t>(static_cast<uint8_t>(bytes[1])) << 8)
        | (static_cast<uint32_t>(static_cast<uint8_t>(bytes[2])) << 16)
        | (static_cast<uint32_t>(static_cast<uint8_t>(bytes[3])) << 24);
}

uint64_t readU64(const char * bytes) {
    uint64_t value = 0;
    for (int index = 7; index >= 0; --index) value = (value << 8) | static_cast<uint8_t>(bytes[index]);
    return value;
}

void writeFrame(uint8_t type, const std::string & payload = {}) {
    char header[5] = { static_cast<char>(type), 0, 0, 0, 0 };
    const uint32_t size = static_cast<uint32_t>(payload.size());
    for (int index = 0; index < 4; ++index) header[index + 1] = static_cast<char>((size >> (index * 8)) & 0xff);
    std::cout.write(header, sizeof(header));
    if (!payload.empty()) std::cout.write(payload.data(), static_cast<std::streamsize>(payload.size()));
    std::cout.flush();
}

std::string jsonEscape(const std::string & input) {
    std::string result;
    result.reserve(input.size() + 8);
    for (unsigned char ch : input) {
        switch (ch) {
            case '"': result += "\\\""; break;
            case '\\': result += "\\\\"; break;
            case '\n': result += "\\n"; break;
            case '\r': result += "\\r"; break;
            case '\t': result += "\\t"; break;
            default:
                if (ch < 0x20) result += '?';
                else result += static_cast<char>(ch);
        }
    }
    return result;
}

bool emitError(const std::string & code, const std::string & message) {
    writeFrame(EVENT_ERROR, "{\"code\":\"" + jsonEscape(code) + "\",\"message\":\"" + jsonEscape(message) + "\"}");
    return false;
}

struct Segment {
    int64_t startMs;
    int64_t endMs;
    std::string text;
};

class LiveSession {
public:
    explicit LiveSession(whisper_context * context, std::string backend)
        : context_(context), backend_(std::move(backend)) {}

    bool start(const std::string & language, const std::string & prompt) {
        if (active_) return emitError("session_already_active", "A live session is already active.");
        if (language.empty() || prompt.size() > 1000) return emitError("invalid_session", "Session language or prompt is invalid.");
        language_ = language;
        prompt_ = prompt;
        audio_.clear();
        totalSamples_ = 0;
        decodedSamples_ = 0;
        lastFinalEndMs_ = 0;
        cpuUserMs_ = 0.0;
        cpuSystemMs_ = 0.0;
        inferenceWallMs_ = 0.0;
        cpuMetricsAvailable_ = true;
        active_ = true;
        writeFrame(EVENT_READY, "{\"engine\":\"whisper.cpp\",\"backendRequested\":\"" + jsonEscape(backend_) + "\",\"sampleRate\":16000}");
        return true;
    }

    bool audio(const char * payload, uint32_t size) {
        if (!active_) return emitError("session_not_started", "Audio arrived before session start.");
        if (size < 12 || size > MAX_AUDIO_PAYLOAD || (size - 8) % 4 != 0) return emitError("invalid_audio_frame", "PCM frame size is invalid.");
        const size_t count = (size - 8) / 4;
        if (count > SAMPLE_RATE) return emitError("audio_frame_too_large", "PCM frame exceeds one second.");
        const uint64_t elapsedMs = readU64(payload);
        const uint64_t expectedMs = totalSamples_ * 1000 / SAMPLE_RATE;
        if (elapsedMs + 1000 < expectedMs || elapsedMs > expectedMs + 2000) return emitError("audio_timeline_invalid", "PCM timestamps are out of order.");
        for (size_t index = 0; index < count; ++index) {
            float sample;
            uint32_t bits = readU32(payload + 8 + index * 4);
            std::memcpy(&sample, &bits, sizeof(sample));
            if (!std::isfinite(sample)) return emitError("invalid_pcm_sample", "PCM contains a non-finite sample.");
            audio_.push_back(std::clamp(sample, -1.0f, 1.0f));
        }
        totalSamples_ += count;
        if (audio_.size() > MAX_SAMPLES) {
            const size_t remove = audio_.size() - MAX_SAMPLES;
            audio_.erase(audio_.begin(), audio_.begin() + static_cast<std::ptrdiff_t>(remove));
        }
        if (audio_.size() >= WINDOW_SAMPLES && totalSamples_ - decodedSamples_ >= STEP_SAMPLES) {
            if (!decode(false)) return false;
            decodedSamples_ = totalSamples_;
        }
        return true;
    }

    bool stop() {
        if (!active_) return emitError("session_not_started", "Stop arrived without an active session.");
        if (audio_.size() >= SAMPLE_RATE && !decode(true)) return false;
        active_ = false;
        audio_.clear();
        const unsigned logicalCpuCount = std::max(1u, std::thread::hardware_concurrency());
        const double cpuTimeMs = cpuUserMs_ + cpuSystemMs_;
        const double cpuCoreEquivalentUtilizationPercent = inferenceWallMs_ > 0.0
            ? cpuTimeMs / inferenceWallMs_ * 100.0
            : 0.0;
        const double cpuCapacitySharePercent = cpuCoreEquivalentUtilizationPercent / logicalCpuCount;
        writeFrame(EVENT_COMPLETE,
            "{\"cpuMetricsAvailable\":" + std::string(cpuMetricsAvailable_ ? "true" : "false")
            + ",\"cpuUserMs\":" + std::to_string(cpuUserMs_)
            + ",\"cpuSystemMs\":" + std::to_string(cpuSystemMs_)
            + ",\"cpuTimeMs\":" + std::to_string(cpuTimeMs)
            + ",\"inferenceWallMs\":" + std::to_string(inferenceWallMs_)
            + ",\"logicalCpuCount\":" + std::to_string(logicalCpuCount)
            + ",\"cpuCoreEquivalentUtilizationPercent\":" + std::to_string(cpuCoreEquivalentUtilizationPercent)
            + ",\"cpuCapacitySharePercent\":" + std::to_string(cpuCapacitySharePercent) + "}");
        return true;
    }

    bool cancel() {
        if (!active_) return emitError("session_not_started", "Cancel arrived without an active session.");
        active_ = false;
        audio_.clear();
        writeFrame(EVENT_CANCELLED, "{}");
        return true;
    }

private:
    bool decode(bool flush) {
        const int64_t windowStartMs = static_cast<int64_t>((totalSamples_ - audio_.size()) * 1000 / SAMPLE_RATE);
        auto params = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        params.n_threads = std::max(1, std::min(4, static_cast<int>(std::thread::hardware_concurrency())));
        params.language = language_ == "auto" ? "auto" : language_.c_str();
        params.no_context = false;
        params.no_timestamps = false;
        params.print_progress = false;
        params.print_realtime = false;
        params.print_timestamps = false;
        params.initial_prompt = prompt_.empty() ? nullptr : prompt_.c_str();
        struct rusage usageBefore {};
        struct rusage usageAfter {};
        const bool haveUsageBefore = getrusage(RUSAGE_SELF, &usageBefore) == 0;
        const auto inferenceStart = std::chrono::steady_clock::now();
        const int inferenceResult = whisper_full(context_, params, audio_.data(), static_cast<int>(audio_.size()));
        const auto inferenceEnd = std::chrono::steady_clock::now();
        const bool haveUsageAfter = getrusage(RUSAGE_SELF, &usageAfter) == 0;
        inferenceWallMs_ += std::chrono::duration<double, std::milli>(inferenceEnd - inferenceStart).count();
        if (haveUsageBefore && haveUsageAfter) {
            cpuUserMs_ += timevalMs(usageAfter.ru_utime) - timevalMs(usageBefore.ru_utime);
            cpuSystemMs_ += timevalMs(usageAfter.ru_stime) - timevalMs(usageBefore.ru_stime);
        } else {
            cpuMetricsAvailable_ = false;
        }
        if (inferenceResult != 0) {
            return emitError("inference_failed", "whisper.cpp could not decode this live window.");
        }
        const int64_t windowEndMs = static_cast<int64_t>(totalSamples_ * 1000 / SAMPLE_RATE);
        std::vector<Segment> partial;
        const int nSegments = whisper_full_n_segments(context_);
        for (int index = 0; index < nSegments; ++index) {
            const char * rawText = whisper_full_get_segment_text(context_, index);
            if (!rawText) continue;
            std::string text(rawText);
            const auto first = text.find_first_not_of(" \t\r\n");
            if (first == std::string::npos) continue;
            const auto last = text.find_last_not_of(" \t\r\n");
            text = text.substr(first, last - first + 1);
            const int64_t startMs = windowStartMs + whisper_full_get_segment_t0(context_, index) * 10;
            const int64_t endMs = windowStartMs + whisper_full_get_segment_t1(context_, index) * 10;
            if (endMs <= lastFinalEndMs_) continue;
            Segment segment{startMs, endMs, text};
            if (flush || endMs <= windowEndMs - KEEP_MS) {
                if (segment.startMs >= lastFinalEndMs_) {
                    writeFrame(EVENT_FINAL, "{\"timestampMs\":" + std::to_string(segment.startMs)
                        + ",\"endMs\":" + std::to_string(segment.endMs)
                        + ",\"text\":\"" + jsonEscape(segment.text) + "\"}");
                    lastFinalEndMs_ = segment.endMs;
                }
            } else partial.push_back(std::move(segment));
        }
        if (!flush && !partial.empty()) {
            const auto & segment = partial.back();
            writeFrame(EVENT_PARTIAL, "{\"timestampMs\":" + std::to_string(segment.startMs)
                + ",\"endMs\":" + std::to_string(segment.endMs)
                + ",\"text\":\"" + jsonEscape(segment.text) + "\"}");
        }
        return true;
    }

    whisper_context * context_;
    std::string backend_;
    std::string language_ = "auto";
    std::string prompt_;
    std::vector<float> audio_;
    uint64_t totalSamples_ = 0;
    uint64_t decodedSamples_ = 0;
    int64_t lastFinalEndMs_ = 0;
    double cpuUserMs_ = 0.0;
    double cpuSystemMs_ = 0.0;
    double inferenceWallMs_ = 0.0;
    bool cpuMetricsAvailable_ = true;
    bool active_ = false;
};
}

int main(int argc, char ** argv) {
    if (argc == 2 && std::string(argv[1]) == "--protocol-version") {
        std::cout << "flowmeet-whisper-framed-v1\n";
        return 0;
    }
    if (argc != 3) {
        std::cerr << "usage: flowmeet-whisper-live MODEL_PATH auto|cpu|metal\n";
        return 64;
    }
    const std::string modelPath = argv[1];
    const std::string backend = argv[2];
    if (backend != "auto" && backend != "cpu" && backend != "metal") return 64;
    auto contextParams = whisper_context_default_params();
    contextParams.use_gpu = backend != "cpu";
    whisper_context * context = whisper_init_from_file_with_params(modelPath.c_str(), contextParams);
    if (!context) {
        writeFrame(EVENT_ERROR, "{\"code\":\"model_load_failed\",\"message\":\"whisper.cpp could not load the configured model.\"}");
        return 1;
    }
    LiveSession session(context, backend);
    bool keepRunning = true;
    while (keepRunning) {
        char header[5];
        if (!readExact(header, sizeof(header))) break;
        const uint8_t type = static_cast<uint8_t>(header[0]);
        const uint32_t length = readU32(header + 1);
        const uint32_t limit = type == FRAME_AUDIO ? MAX_AUDIO_PAYLOAD : type == FRAME_START ? MAX_START_PAYLOAD : 0;
        if (type != FRAME_START && type != FRAME_AUDIO && type != FRAME_STOP && type != FRAME_CANCEL) {
            emitError("unknown_frame_type", "Helper received an unknown frame type.");
            break;
        }
        if (length > limit) {
            emitError("frame_too_large", "Helper frame exceeded its size limit.");
            break;
        }
        std::string payload(length, '\0');
        if (length && !readExact(payload.data(), length)) break;
        if (type == FRAME_START) {
            if (length < 3) { keepRunning = emitError("invalid_start_frame", "Start frame is malformed."); continue; }
            const size_t languageLength = static_cast<uint8_t>(payload[0]);
            if (languageLength > 8 || 3 + languageLength > length) { keepRunning = emitError("invalid_start_frame", "Start frame is malformed."); continue; }
            const uint16_t promptLength = static_cast<uint8_t>(payload[1 + languageLength])
                | (static_cast<uint16_t>(static_cast<uint8_t>(payload[2 + languageLength])) << 8);
            if (3 + languageLength + promptLength != length) { keepRunning = emitError("invalid_start_frame", "Start frame is malformed."); continue; }
            keepRunning = session.start(payload.substr(1, languageLength), payload.substr(3 + languageLength));
        } else if (type == FRAME_AUDIO) {
            keepRunning = session.audio(payload.data(), length);
        } else if (type == FRAME_STOP) {
            if (length) { keepRunning = emitError("invalid_control_frame", "Stop frame must be empty."); continue; }
            keepRunning = session.stop();
        } else if (type == FRAME_CANCEL) {
            if (length) { keepRunning = emitError("invalid_control_frame", "Cancel frame must be empty."); continue; }
            keepRunning = session.cancel();
        }
    }
    whisper_free(context);
    return 0;
}
