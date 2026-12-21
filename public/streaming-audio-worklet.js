/* Capture microphone PCM at 16 kHz for the local streaming transcription worker. */
class StreamingAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sourceFrames = 0;
    this.nextSourcePosition = 0;
    this.previousSample = 0;
    this.outputSamples = 0;
    this.block = new Float32Array(16000);
    this.blockLength = 0;
    this.closed = false;
    this.port.onmessage = ({ data }) => {
      if (data?.type === 'flush') {
        this.#emitBlock();
        this.port.postMessage({ type: 'flushed' });
        this.closed = true;
      }
    };
  }

  #emitBlock() {
    if (!this.blockLength) return;
    const samples = this.block.slice(0, this.blockLength);
    this.port.postMessage({
      type: 'pcm',
      samples: samples.buffer,
      sampleRate: 16000,
      elapsedMs: this.outputSamples * 1000 / 16000,
    }, [samples.buffer]);
    this.blockLength = 0;
  }

  process(inputs, outputs) {
    // A zeroed output keeps this worklet from monitoring or feeding audio back.
    for (const output of outputs) for (const channel of output) channel.fill(0);
    if (this.closed) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    const frames = channels[0].length;
    const mono = new Float32Array(frames);
    for (let channel = 0; channel < channels.length; channel++) {
      const source = channels[channel];
      for (let i = 0; i < frames; i++) mono[i] += source[i] / channels.length;
    }

    const sourceStart = this.sourceFrames;
    const sourceEnd = sourceStart + frames;
    const step = sampleRate / 16000;
    const sampleAt = (index) => index < sourceStart ? this.previousSample : mono[index - sourceStart];
    while (this.nextSourcePosition + 1 < sourceEnd) {
      const leftIndex = Math.floor(this.nextSourcePosition);
      const mix = this.nextSourcePosition - leftIndex;
      const sample = sampleAt(leftIndex) * (1 - mix) + sampleAt(leftIndex + 1) * mix;
      this.block[this.blockLength++] = sample;
      this.outputSamples++;
      this.nextSourcePosition += step;
      if (this.blockLength === this.block.length) this.#emitBlock();
    }
    this.previousSample = mono[frames - 1];
    this.sourceFrames = sourceEnd;
    return true;
  }
}

registerProcessor('streaming-audio-processor', StreamingAudioProcessor);
