import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiAuthed } from '@/lib/api';
import { AdminShell } from '@/components/admin-shell';
import { ConfirmButton } from '@/components/assistant-forms';
import { deleteConversation } from '../../actions';

type Transcript = {
  hasMore: boolean;
  conversation: { id: string; kind: 'CHAT' | 'NEARBY'; title: string; summary: string | null; keyPoints: string[]; consentAt: string | null };
  messages: Array<{
    id: string; role: 'USER' | 'ASSISTANT'; content: string; speaker: string | null; interrupted: boolean; createdAt: string;
    actions: Array<{ name: string; summary: string; outcome: 'done' | 'failed' | 'declined' }> | null;
  }>;
};

const who = (speaker: string | null) => {
  const number = /^speaker_(\d+)$/.exec(speaker ?? '')?.[1];
  return number ? `Speaker ${Number(number) + 1}` : 'Someone';
};

export default async function ConversationPage({
  params, searchParams,
}: { params: Promise<{ conversationId: string }>; searchParams: Promise<{ before?: string }> }) {
  const { conversationId } = await params;
  const { before } = await searchParams;
  const path = `/assistant/conversations/${encodeURIComponent(conversationId)}`;
  const result = await apiAuthed<Transcript>('admin', `${path}${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  if (!result.ok && result.error.code === 'UNAUTHENTICATED') redirect('/admin/login');
  if (!result.ok) return <AdminShell title="Conversation"><p className="text-sm text-ink-muted">{result.error.message}</p></AdminShell>;

  const { conversation, messages, hasMore } = result.data;
  const nearby = conversation.kind === 'NEARBY';
  return (
    <AdminShell
      title={conversation.title}
      description={nearby ? 'Nearby conversation. Only the words were kept, never the audio.' : undefined}
      actions={<ConfirmButton label="Delete" question="Delete this for good?" action={deleteConversation.bind(null, conversation.id)} then="/admin/assistant?tab=conversations" />}
    >
      <div className="flex max-w-3xl flex-col gap-5">
        <Link className="text-sm underline" href="/admin/assistant?tab=conversations">All conversations</Link>
        {conversation.summary ? (
          <section className="rounded-xl border border-line bg-white p-5 text-sm">
            <h2 className="text-base font-semibold">Summary</h2>
            <p className="mt-2">{conversation.summary}</p>
            {conversation.keyPoints.length > 0 ? <ul className="mt-2 list-disc pl-5">{conversation.keyPoints.map((p) => <li key={p}>{p}</li>)}</ul> : null}
          </section>
        ) : null}
        {hasMore && messages[0] ? <Link className="text-sm underline" href={`?before=${encodeURIComponent(messages[0].createdAt)}`}>Earlier messages</Link> : null}
        <ol className="flex flex-col gap-4">
          {messages.map((m) => (
            <li key={m.id} className="text-sm">
              <p className="text-ink-muted">
                {m.role === 'ASSISTANT' ? 'Assistant' : nearby ? who(m.speaker) : 'You'}
                {' · '}{new Date(m.createdAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
              </p>
              {m.content ? <p className="mt-0.5 whitespace-pre-wrap break-words">{m.content}{m.interrupted ? <span className="text-ink-muted"> (interrupted)</span> : null}</p> : null}
              {m.actions?.map((a, i) => (
                <p key={i} className="mt-1 break-words text-ink-muted">{a.summary} · {a.outcome === 'done' ? 'Done' : a.outcome === 'declined' ? 'You declined' : 'Didn’t work'}</p>
              ))}
            </li>
          ))}
        </ol>
      </div>
    </AdminShell>
  );
}
