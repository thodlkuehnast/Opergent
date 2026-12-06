// Watches the open topic's work folder so the explorer refreshes by itself.

import { watch, type FSWatcher } from 'node:fs'

export class FolderWatcher {
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private topicId: string | null = null

  constructor(private readonly onChange: (topicId: string) => void) {}

  start(topicId: string, folder: string): void {
    this.stop()
    this.topicId = topicId
    try {
      this.watcher = watch(folder, { recursive: true }, () => this.schedule())
      this.watcher.on('error', (err) => {
        console.warn('Folder watch ended:', err)
        this.stop()
      })
    } catch (err) {
      console.warn('Folder watch not possible:', err)
      this.watcher = null
    }
  }

  stop(): void {
    this.watcher?.close()
    this.watcher = null
    this.topicId = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.topicId) this.onChange(this.topicId)
    }, 400)
  }
}
