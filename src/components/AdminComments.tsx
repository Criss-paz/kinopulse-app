import { useState } from 'react'
import { movies } from '../lib/catalog'
import { moderateComment, removeProfilePhoto, timeAgo, type AdminComment } from '../lib/social'

export interface CommentsData {
  removed: AdminComment[]
  recent: AdminComment[]
  visible: number
  hidden: number
  ratings: number
}

const titleOf = (id: string) => movies.find((m) => m.id === id)?.title ?? id

// "Groserías: verga, puta" → the words, to blank them out in the text offered for editing.
function flaggedWords(reason: string | null): string[] {
  const m = /^Groserías: (.*)$/.exec(reason ?? '')
  return m ? m[1].split(', ').filter(Boolean) : []
}

function censor(text: string, words: string[]): string {
  let out = text
  for (const w of words) out = out.split(w).join('*'.repeat(Math.min(w.length, 5)))
  return out
}

// Comment moderation in the admin panel: what was hidden (by the word filter, by its author or by
// the admin) and why, with buttons to bring it back as it was or with the text fixed; and the latest
// visible comments, with a button to hide one.
export default function AdminComments({ password, data, onChange }: { password: string; data: CommentsData; onChange: (d: CommentsData) => void }) {
  const [editing, setEditing] = useState<Record<number, string>>({})
  const [hiding, setHiding] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(0)
  const [failed, setFailed] = useState('')

  const act = async (c: AdminComment, action: 'remove' | 'restore' | 'edit', extra: { text?: string; reason?: string } = {}) => {
    setBusy(c.cid)
    setFailed('')
    const ok = await moderateComment(password, c.cid, action, extra)
    setBusy(0)
    if (!ok) {
      setFailed('No se pudo guardar el cambio. Inténtalo de nuevo.')
      return
    }
    const now = Math.floor(Date.now() / 1000)
    const without = (list: AdminComment[]) => list.filter((x) => x.cid !== c.cid)
    if (action === 'remove') {
      const moved = { ...c, removed_by: 'Administrador', reason: extra.reason || 'Sin motivo', removed_at: now }
      onChange({ ...data, recent: without(data.recent), removed: [moved, ...without(data.removed)], visible: data.visible - 1, hidden: data.hidden + 1 })
    } else {
      const back = action === 'edit' ? { ...c, original: c.original ?? c.text, text: extra.text ?? c.text, edited: 1 } : c
      onChange({ ...data, removed: without(data.removed), recent: [back, ...without(data.recent)], visible: data.visible + 1, hidden: data.hidden - 1 })
    }
    setEditing(({ [c.cid]: _, ...rest }) => rest)
    setHiding(({ [c.cid]: _, ...rest }) => rest)
  }

  const header = (c: AdminComment) => (
    <p className="text-sm text-white/50">
      <span className="font-semibold text-white">{c.name}</span> en <span className="text-pulse-cyan">{titleOf(c.movie)}</span> · {timeAgo(c.created)}
      {c.edited ? ' · editado' : ''}
      {c.uid && (
        <button
          data-nav
          className="ml-3 rounded-full px-2 py-0.5 text-xs text-white/60 hover:bg-white/10 focus-visible:ring-4 focus-visible:ring-pulse-cyan"
          onClick={() => removeProfilePhoto(password, c.uid!).then((ok) => setFailed(ok ? `Se quitó la foto de perfil de ${c.name}.` : 'No se pudo quitar la foto.'))}
        >
          Quitar su foto de perfil
        </button>
      )}
    </p>
  )

  return (
    <section className="kp-panel mt-6">
      <h2 className="kp-panel-title">💬 Comentarios y calificaciones</h2>
      <p className="text-white/60">
        {data.visible} publicados · {data.hidden} ocultos · {data.ratings} calificaciones con estrellas
      </p>
      {failed && <p className="text-pulse-amber">{failed}</p>}

      <h3 className="mt-2 text-lg font-bold text-white">Ocultos ({data.removed.length})</h3>
      {data.removed.length === 0 ? (
        <p className="text-white/50">No se ha ocultado ningún comentario.</p>
      ) : (
        <ul className="w-full divide-y divide-white/5">
          {data.removed.map((c) => (
            <li key={c.cid} data-nav-group={`mod-${c.cid}`} className="space-y-2 py-3">
              {header(c)}
              <p className="whitespace-pre-line break-words text-white/90">{c.text}</p>
              {c.original && c.original !== c.text && <p className="whitespace-pre-line break-words text-sm text-white/40">Original: {c.original}</p>}
              <p className="text-sm text-pulse-amber">
                Lo ocultó: <b>{c.removed_by}</b> · {c.reason} {c.removed_at ? `· ${timeAgo(c.removed_at)}` : ''}
              </p>
              {editing[c.cid] !== undefined ? (
                <div className="space-y-2">
                  <textarea
                    data-nav
                    rows={3}
                    value={editing[c.cid]}
                    onChange={(e) => setEditing({ ...editing, [c.cid]: e.target.value })}
                    className="w-full resize-none rounded-xl bg-white/10 px-4 py-3 text-white outline-none focus:ring-4 focus:ring-pulse-cyan"
                    aria-label="Texto corregido"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" disabled={busy === c.cid} onClick={() => act(c, 'edit', { text: editing[c.cid] })}>
                      Guardar y publicar
                    </button>
                    <button data-nav className="kp-btn kp-btn-sm" onClick={() => setEditing(({ [c.cid]: _, ...rest }) => rest)}>
                      Cancelar
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button data-nav className="kp-btn kp-btn-sm" onClick={() => setEditing({ ...editing, [c.cid]: censor(c.text, flaggedWords(c.reason)) })}>
                    ✎ Editar y restaurar
                  </button>
                  <button data-nav className="kp-btn kp-btn-sm" disabled={busy === c.cid} onClick={() => act(c, 'restore')}>
                    ↩ Restaurar tal cual
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3 className="mt-4 text-lg font-bold text-white">Últimos publicados</h3>
      {data.recent.length === 0 ? (
        <p className="text-white/50">Todavía no hay comentarios.</p>
      ) : (
        <ul className="w-full divide-y divide-white/5">
          {data.recent.map((c) => (
            <li key={c.cid} data-nav-group={`pub-${c.cid}`} className="space-y-2 py-3">
              {header(c)}
              <p className="whitespace-pre-line break-words text-white/90">{c.text}</p>
              {hiding[c.cid] !== undefined ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    data-nav
                    value={hiding[c.cid]}
                    onChange={(e) => setHiding({ ...hiding, [c.cid]: e.target.value })}
                    placeholder="Motivo (p. ej. spoiler, ofensivo)"
                    className="min-w-0 flex-1 rounded-full bg-white/10 px-4 py-2 text-white placeholder-white/40 outline-none focus:ring-4 focus:ring-pulse-cyan"
                    aria-label="Motivo"
                  />
                  <button data-nav className="kp-btn kp-btn-sm kp-btn-primary" disabled={busy === c.cid} onClick={() => act(c, 'remove', { reason: hiding[c.cid] })}>
                    Ocultar
                  </button>
                  <button data-nav className="kp-btn kp-btn-sm" onClick={() => setHiding(({ [c.cid]: _, ...rest }) => rest)}>
                    Cancelar
                  </button>
                </div>
              ) : (
                <button data-nav className="kp-btn kp-btn-sm" onClick={() => setHiding({ ...hiding, [c.cid]: '' })}>
                  🚫 Ocultar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
