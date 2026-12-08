import { useEffect, useState } from 'react'
import type { Persona, Topic } from '../../../shared/types'
import { api } from '../api'
import { PersonaAvatars } from '../components/Avatar'
import { DeleteDialog, topicDeleteText } from '../components/DeleteDialog'
import { TopicDialog } from '../components/TopicDialog'
import { TopicFolders } from '../components/TopicFolders'
import { TopicIcon } from '../components/TopicIcon'
import { useNotice } from '../components/Notices'
import { WorkingLamp } from '../components/WorkingLamp'

interface Props {
  personas: Persona[]
  baseFolder: string
  onOpen(topicId: string): void
  onGoToPersonas(): void
}

export function TopicsView({ personas, baseFolder, onOpen, onGoToPersonas }: Props) {
  const notice = useNotice()
  const [topics, setTopics] = useState<Topic[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<Topic | null>(null)

  useEffect(() => {
    api.topics.list().then(setTopics).catch(notice.error)
  }, [notice])

  // The archivist gives a new topic its icon a little later.
  useEffect(() => api.topics.onChange((topic) => setTopics((list) => list?.map((t) => (t.id === topic.id ? topic : t)) ?? list)), [])

  /** Deletes the topic for good or archives it; it leaves the list either way. */
  const remove = async (topic: Topic, how: 'delete' | 'archive') => {
    try {
      await (how === 'delete' ? api.topics.delete(topic.id) : api.topics.archive(topic.id))
      setDeleting(null)
      setTopics((list) => list?.filter((t) => t.id !== topic.id) ?? null)
      notice.info(how === 'delete' ? `“${topic.title}” deleted.` : `“${topic.title}” archived.`)
    } catch (err) {
      notice.error(err)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Topics</h1>
        <button className="btn primary" onClick={() => setCreating(true)}>
          New topic
        </button>
      </div>
      {topics && topics.length === 0 && (
        <div className="empty">
          <h3>No topics yet</h3>
          <p>A topic brings together personas, rooms and a work folder.</p>
          {personas.length === 0 && (
            <p>
              Tip: create a few{' '}
              <button className="link" onClick={onGoToPersonas}>
                personas
              </button>{' '}
              first, then you can invite them right away.
            </p>
          )}
        </div>
      )}
      <div className="cards topic-cards">
        {topics?.map((topic) => (
          <div key={topic.id} className="card-wrap" data-testid="topic-card">
            <button className="card clickable" onClick={() => onOpen(topic.id)}>
              <h3 className="topic-head">
                <TopicIcon topic={topic} />
                <span>{topic.title}</span>
                <WorkingLamp topicId={topic.id} testId="topic-working" />
                {topic.blackBox && <span className="badge">Black box</span>}
              </h3>
              <p>{topic.description || 'No description'}</p>
              <PersonaAvatars ids={topic.participants} personas={personas} />
            </button>
            <button
              className="btn small danger card-delete"
              title={`Delete or archive “${topic.title}”`}
              aria-label={`Delete ${topic.title}`}
              onClick={() => setDeleting(topic)}
            >
              Delete
            </button>
            <TopicFolders topic={topic} personas={personas} />
          </div>
        ))}
      </div>
      {deleting && (
        <DeleteDialog
          title={`Delete topic “${deleting.title}”?`}
          text={topicDeleteText}
          onDelete={() => remove(deleting, 'delete')}
          onArchive={() => remove(deleting, 'archive')}
          onCancel={() => setDeleting(null)}
        />
      )}
      {creating && (
        <TopicDialog
          personas={personas}
          baseFolder={baseFolder}
          onClose={() => setCreating(false)}
          onSaved={(topic) => {
            setCreating(false)
            onOpen(topic.id)
          }}
        />
      )}
    </div>
  )
}
