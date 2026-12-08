// The folders of a topic, to the right of its card in the overview Topics. A
// click opens one in Explorer; the ⓘ next to it says what it holds, why it is
// a folder of its own and who reaches it.

import { useEffect, useRef, useState } from 'react'
import type { Persona, Topic, TopicFolder } from '../../../shared/types'
import { api } from '../api'
import { folderInfo, folderLabel } from '../topicFolders'
import { InfoTip, WithCode } from './InfoTip'
import { useNotice } from './Notices'

export function TopicFolders({ topic, personas }: { topic: Topic; personas: Persona[] }) {
  const notice = useNotice()
  const list = useRef<HTMLDivElement>(null)
  const [folders, setFolders] = useState<TopicFolder[]>([])
  // Again when the topic changes, such as its participants or its work folder.
  useEffect(() => {
    let live = true
    api.topics
      .folders(topic.id)
      .then((list) => live && setFolders(list))
      .catch((err) => live && notice.error(err))
    return () => {
      live = false
    }
  }, [topic, notice])

  const open = (folder: TopicFolder) => {
    api.topics.openFolder(topic.id, folder.key).catch(notice.error)
  }
  const link = (folder: TopicFolder, text: string, name = text) => (
    <button
      type="button"
      className="link topic-folder"
      aria-label={name}
      title={folder.exists ? `Open in Explorer: ${folder.path}` : `Not there now: ${folder.path}`}
      disabled={!folder.exists}
      onClick={() => open(folder)}
    >
      {text}
    </button>
  )
  const info = (folder: TopicFolder, paths: TopicFolder[]) => {
    const text = folderInfo(folder, topic, personas, folders)
    return (
      // Its box goes to the left of the list, over the card, and leaves the other folders free.
      <InfoTip label={`About “${text.title}”`} beside={list}>
        <strong className="info-tip-title">{text.title}</strong>
        {paths.map((f) => (
          <span key={f.key} className="path">
            {f.path}
          </span>
        ))}
        <span className="info-tip-section">What is here</span>
        {text.what.map((line) => (
          <p key={line}>
            <WithCode text={line} />
          </p>
        ))}
        <span className="info-tip-section">Why a folder of its own</span>
        <p>
          <WithCode text={text.why} />
        </p>
        <span className="info-tip-section">Who has access</span>
        <p>
          <WithCode text={text.who} />
        </p>
      </InfoTip>
    )
  }

  const memories = folders.filter((f) => f.kind === 'memory')
  return (
    <div ref={list} className="topic-folders" data-testid="topic-folders">
      <span className="topic-folders-head">Folders</span>
      <ul>
        {folders
          .filter((f) => f.kind === 'work' || f.kind === 'data')
          .map((folder) => (
            <li key={folder.key}>
              {link(folder, folderLabel(folder, personas))}
              {info(folder, [folder])}
            </li>
          ))}
        {memories.length > 0 && (
          <li className="topic-folder-memories">
            <span>Memories</span>
            {info(memories[0], memories)}
            <span className="topic-folder-names">
              {memories.map((folder) => {
                const name = folderLabel(folder, personas)
                const former = topic.formerParticipants.includes(folder.personaId)
                return (
                  <span key={folder.key} className={former ? 'former' : undefined}>
                    {link(folder, former ? `${name} (left)` : name, `Memory of ${name} for this topic`)}
                  </span>
                )
              })}
            </span>
          </li>
        )}
        {folders
          .filter((f) => f.kind === 'backup')
          .map((folder) => (
            <li key={folder.key}>
              {link(folder, folderLabel(folder, personas))}
              {info(folder, [folder])}
            </li>
          ))}
      </ul>
    </div>
  )
}
