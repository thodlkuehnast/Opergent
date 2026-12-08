import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { FileEntry, Room, Topic } from '../../../shared/types'
import { api, errorMessage } from '../api'
import { SplitLine, useStoredSize } from '../split'
import { useUnsaved } from '../unsaved'
import { LiveLog } from './LiveLog'
import { useNotice } from './Notices'
import { TextEditor } from './TextEditor'

/** Markdown files open in the editor in the lower half. */
const EDITABLE = /\.(md|markdown)$/i

function editorId(topicId: string, relPath: string): string {
  return `file:${topicId}:${relPath}`
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function FileEditor({ topic, entry, refresh }: { topic: Topic; entry: FileEntry; refresh: number }) {
  const load = useCallback(async () => {
    const file = await api.explorer.readText(topic.id, entry.relPath)
    return { text: file.text, version: file.modified }
  }, [topic.id, entry.relPath])
  const save = useCallback(async (text: string) => {
    const file = await api.explorer.writeText(topic.id, entry.relPath, text)
    return { text: file.text, version: file.modified }
  }, [topic.id, entry.relPath])
  return (
    <TextEditor
      id={editorId(topic.id, entry.relPath)}
      label={entry.name}
      heading={
        <>
          <span aria-hidden="true">📝</span> {entry.name}
        </>
      }
      load={load}
      save={save}
      refresh={refresh}
    />
  )
}

/**
 * The files of the work folder. Below them, a Markdown file you select opens
 * in the editor; otherwise the log of the open room shows there as it grows.
 */
export function Explorer({ topic, room, controls }: { topic: Topic; room?: Room; controls?: ReactNode }) {
  const notice = useNotice()
  const unsaved = useUnsaved()
  const [refresh, setRefresh] = useState(0)
  const [children, setChildren] = useState<Record<string, FileEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']))
  const [selected, setSelected] = useState<FileEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [liveClosed, setLiveClosed] = useState(false)
  const [editorShare, setEditorShare] = useStoredSize('files-editor', 0.5, 0.1, 0.9)
  const treeBody = useRef<HTMLDivElement>(null)
  const editorBody = useRef<HTMLDivElement>(null)
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded

  const load = useCallback(
    async (dir: string) => {
      try {
        const entries = await api.explorer.list(topic.id, dir)
        setChildren((prev) => ({ ...prev, [dir]: entries }))
        if (dir === '') setError(null)
      } catch (err) {
        if (dir === '') setError(errorMessage(err))
        else
          setExpanded((prev) => {
            const next = new Set(prev)
            next.delete(dir)
            return next
          })
      }
    },
    [topic.id]
  )

  const reloadAll = useCallback(() => {
    for (const dir of expandedRef.current) void load(dir)
    setRefresh((n) => n + 1)
  }, [load])

  useEffect(() => {
    setChildren({})
    setExpanded(new Set(['']))
    setSelected(null)
    void load('')
    api.explorer.watch(topic.id).catch(() => undefined)
    return () => {
      api.explorer.watch(null).catch(() => undefined)
    }
  }, [topic.id, topic.workFolder, load])

  useEffect(() => api.explorer.onChange((id) => id === topic.id && reloadAll()), [topic.id, reloadAll])

  // In another room its log opens below, unless a file is open in the editor.
  useEffect(() => setLiveClosed(false), [room?.id])

  const toggle = (entry: FileEntry) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(entry.relPath)) next.delete(entry.relPath)
      else {
        next.add(entry.relPath)
        void load(entry.relPath)
      }
      return next
    })
  }

  const editing = selected && selected.kind === 'file' && EDITABLE.test(selected.name) ? selected : null
  const live = room && !editing && !liveClosed ? room : null
  const lower = editing !== null || live !== null

  /** Another entry: unsaved changes in the editor are not lost without asking. */
  const select = async (entry: FileEntry): Promise<boolean> => {
    if (editing && entry.relPath !== editing.relPath && !(await unsaved.confirmDiscard([editorId(topic.id, editing.relPath)]))) {
      return false
    }
    setSelected(entry)
    return true
  }

  /** The log of the room below the files again, in place of the editor. */
  const showLog = async () => {
    if (editing && !(await unsaved.confirmDiscard([editorId(topic.id, editing.relPath)]))) return
    if (editing) setSelected(null)
    setLiveClosed(false)
  }

  const open = (entry: FileEntry) =>
    api.explorer
      .open(topic.id, entry.relPath)
      .then((how) => {
        if (how === 'shown') notice.info(`${entry.name} is a program or script, so Opergent does not start it. It is shown in the file manager.`)
      })
      .catch(notice.error)
  const reveal = (relPath: string) => api.explorer.reveal(topic.id, relPath).catch(notice.error)

  const renderLevel = (dir: string, depth: number) => {
    const entries = children[dir]
    if (!entries) return null
    if (entries.length === 0 && dir === '') {
      return <div className="hint" style={{ padding: '12px 14px' }}>The folder is empty.</div>
    }
    return (
      <ul className="tree">
        {entries.map((entry) => {
          const isDir = entry.kind === 'dir'
          const isOpen = expanded.has(entry.relPath)
          return (
            <li key={entry.relPath}>
              <div
                className={`tree-row ${selected?.relPath === entry.relPath ? 'selected' : ''}`}
                style={{ paddingLeft: 10 + depth * 16 }}
                onClick={async () => {
                  if ((await select(entry)) && isDir) toggle(entry)
                }}
                onDoubleClick={() => !isDir && open(entry)}
                title={entry.relPath}
              >
                <span className="chevron">{isDir ? (isOpen ? '▾' : '▸') : ''}</span>
                <span aria-hidden="true">{isDir ? '📁' : '📄'}</span>
                <span className="name">{entry.name}</span>
                {!isDir && <span className="size">{formatSize(entry.size)}</span>}
              </div>
              {isDir && isOpen && renderLevel(entry.relPath, depth + 1)}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <>
      <div className="column-head">
        {controls}
        <h2>Work folder</h2>
        {room && !live && (
          <button className="btn small" title={`Show the log of # ${room.name} below the files`} onClick={showLog}>
            <span aria-hidden="true">📜</span> Log
          </button>
        )}
        <button className="btn small icon" title="Refresh" aria-label="Refresh" onClick={reloadAll}>
          ⟳
        </button>
        <button className="btn small" onClick={() => api.explorer.open(topic.id, '').catch(notice.error)}>
          Open in Explorer
        </button>
      </div>
      <div
        className={`column-body ${lower ? 'half' : ''}`}
        ref={treeBody}
        style={lower ? { flex: `${1 - editorShare} 1 0` } : undefined}
      >
        {error ? <div className="hint" style={{ padding: 14 }}>{error}</div> : renderLevel('', 0)}
      </div>
      <div className="explorer-foot">
        <span className="path" title={topic.workFolder}>
          {selected ? selected.relPath : topic.workFolder}
        </span>
        {selected && selected.kind !== 'dir' && (
          <button className="btn small" onClick={() => open(selected)}>
            Open
          </button>
        )}
        {selected && (
          <button className="btn small" onClick={() => reveal(selected.relPath)}>
            Show in folder
          </button>
        )}
      </div>
      {lower && (
        <>
          <SplitLine
            label="Drag to change the height of the editor"
            testId="split-files"
            upper={() => treeBody.current}
            lower={() => editorBody.current}
            onShare={setEditorShare}
          />
          <div className="side-panel" ref={editorBody} style={{ flex: `${editorShare} 1 0` }}>
            {editing ? (
              <FileEditor key={editing.relPath} topic={topic} entry={editing} refresh={refresh} />
            ) : live ? (
              <LiveLog topic={topic} room={live} onClose={() => setLiveClosed(true)} />
            ) : null}
          </div>
        </>
      )}
    </>
  )
}
