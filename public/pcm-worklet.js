// AudioWorklet emitting 20 ms mono PCM16 frames at the AudioContext sample rate.
class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Int16Array(Math.round(sampleRate / 50))
    this.offset = 0
  }
  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      const clamped = Math.max(-1, Math.min(1, channel[i]))
      this.chunk[this.offset++] = clamped * 32767
      if (this.offset === this.chunk.length) {
        const copy = this.chunk.slice()
        this.port.postMessage(copy.buffer, [copy.buffer])
        this.offset = 0
      }
    }
    return true
  }
}
registerProcessor('pcm', PCMProcessor)
