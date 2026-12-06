// Runs in the audio thread: hands the samples of the microphone to the window
// in pieces of a tenth of a second. Nothing is played back.

class OpergentRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    // Kept apart from the piece: once a piece is handed over, its length is 0.
    this.size = Math.round(sampleRate / 10)
    this.piece = new Float32Array(this.size)
    this.filled = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    let read = 0
    while (read < channel.length) {
      const take = Math.min(channel.length - read, this.size - this.filled)
      this.piece.set(channel.subarray(read, read + take), this.filled)
      this.filled += take
      read += take
      if (this.filled === this.size) {
        this.port.postMessage(this.piece, [this.piece.buffer])
        this.piece = new Float32Array(this.size)
        this.filled = 0
      }
    }
    return true
  }
}

registerProcessor('opergent-recorder', OpergentRecorder)
