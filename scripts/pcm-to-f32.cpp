#define MINIAUDIO_IMPLEMENTATION
#define MA_NO_DEVICE_IO
#include "miniaudio.h"

#include <cstdio>
#include <vector>

int main(int argc, char ** argv) {
    if (argc != 2) {
        std::fprintf(stderr, "usage: pcm-to-f32 INPUT_AUDIO\n");
        return 64;
    }

    ma_decoder_config config = ma_decoder_config_init(ma_format_f32, 1, 16000);
    ma_decoder decoder;
    ma_result result = ma_decoder_init_file(argv[1], &config, &decoder);
    if (result != MA_SUCCESS) {
        std::fprintf(stderr, "could not decode audio (%d)\n", result);
        return 1;
    }

    std::vector<float> buffer(16000);
    ma_uint64 totalFrames = 0;
    for (;;) {
        ma_uint64 framesRead = 0;
        result = ma_decoder_read_pcm_frames(&decoder, buffer.data(), buffer.size(), &framesRead);
        if (result != MA_SUCCESS && result != MA_AT_END) {
            std::fprintf(stderr, "audio decode failed (%d)\n", result);
            ma_decoder_uninit(&decoder);
            return 1;
        }
        if (framesRead > 0) {
            if (std::fwrite(buffer.data(), sizeof(float), static_cast<size_t>(framesRead), stdout) != framesRead) {
                std::fprintf(stderr, "could not write decoded PCM\n");
                ma_decoder_uninit(&decoder);
                return 1;
            }
            totalFrames += framesRead;
        }
        if (result == MA_AT_END || framesRead == 0) break;
    }

    ma_decoder_uninit(&decoder);
    if (totalFrames == 0) {
        std::fprintf(stderr, "audio contains no PCM frames\n");
        return 1;
    }
    return 0;
}
