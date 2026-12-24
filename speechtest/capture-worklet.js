// 把麥克風音訊降到 16 kHz，每累積約 0.25 秒送出一次。
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.out = new Float32Array(4096);
    this.length = 0;
    this.sum = 0;
    this.count = 0;
    this.next = this.ratio;
    this.position = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    for (const sample of input) {
      this.sum += sample;
      this.count += 1;
      this.position += 1;
      if (this.position >= this.next) {
        this.out[this.length++] = this.sum / this.count;
        this.sum = 0;
        this.count = 0;
        this.next += this.ratio;
        if (this.length === this.out.length) {
          this.port.postMessage(this.out.slice());
          this.length = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
