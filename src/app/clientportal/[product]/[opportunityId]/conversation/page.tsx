'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiQueryKey, apiSend, useApiQuery } from '@/lib/apiQuery';
import { ListSkeleton } from '@/components/ui/skeleton';
import { useParams } from 'next/navigation';
import { Send } from 'lucide-react';
import { getPusherClient, chatChannelName, type ChatPushMessage } from '@/lib/pusherClient';

interface Message {
  id: number;
  text: string;
  file: string | null;
  fromClient: boolean;
  created: string;
}

// Poll interval mirrors the staff-side ClientChatPanel — kept as a fallback/
// reconciliation path underneath the Pusher push subscribed to below.
const POLL_INTERVAL_MS = 6000;
const EMPTY_MESSAGES: Message[] = [];

export default function ConversationPage() {
  const params = useParams<{ opportunityId: string }>();
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const conversationUrl = `/api/clientportal/${params.opportunityId}/conversation`;

  // Polling is the fallback/reconciliation path underneath the Pusher push
  // subscribed to below.
  const conversationQuery = useApiQuery<{ messages?: Message[] }>(conversationUrl, { refetchInterval: POLL_INTERVAL_MS });
  const messages = conversationQuery.data?.messages ?? EMPTY_MESSAGES;
  const isLoading = conversationQuery.isPending && !conversationQuery.isError;

  useEffect(() => {
    const pusher = getPusherClient();
    if (!pusher || !params.opportunityId) return;

    const opportunityId = Number(params.opportunityId);
    const channel = pusher.subscribe(chatChannelName(opportunityId));
    const handleNewMessage = (message: ChatPushMessage) => {
      queryClient.setQueryData<{ messages?: Message[] }>(apiQueryKey(conversationUrl), (prev) => {
        const list = prev?.messages ?? [];
        return list.some((m) => m.id === message.id) ? prev : { ...prev, messages: [...list, message] };
      });
    };
    channel.bind('new-message', handleNewMessage);

    return () => {
      channel.unbind('new-message', handleNewMessage);
      pusher.unsubscribe(chatChannelName(opportunityId));
    };
  }, [params.opportunityId, conversationUrl, queryClient]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const sendMutation = useMutation({
    mutationFn: (text: string) => apiSend(conversationUrl, 'POST', { text }),
    onSuccess: () => {
      setDraft('');
      return queryClient.invalidateQueries({ queryKey: apiQueryKey(conversationUrl) });
    },
  });
  const isSending = sendMutation.isPending;

  const send = () => {
    if (!draft.trim() || isSending) return;
    sendMutation.mutate(draft.trim());
  };

  if (isLoading) {
    return <div className="mx-auto max-w-4xl rounded-lg border border-slate-200 bg-white"><ListSkeleton rows={6} label="Loading conversation" /></div>;
  }

  return (
    <div className="mx-auto flex h-[calc(100vh-6rem)] max-w-4xl flex-col rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-100 p-6">
        <h1 className="text-lg font-semibold text-slate-900">Conversation with your case manager</h1>
        <p className="mt-1 text-sm text-slate-500">Message your case manager about this case.</p>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-6">
        {messages.length === 0 && <p className="text-sm text-slate-400">No messages yet — say hello.</p>}
        {messages.map((message) => (
          <div key={message.id} className={`flex ${message.fromClient ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[70%] rounded-lg px-4 py-2 text-sm ${message.fromClient ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-800'}`}>
              <p>{message.text}</p>
              <p className={`mt-1 text-[10px] ${message.fromClient ? 'text-blue-100' : 'text-slate-400'}`}>
                {message.fromClient ? 'You' : 'Case manager'} · {new Date(message.created).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}
              </p>
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="flex items-center gap-3 border-t border-slate-100 p-4">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') send(); }}
          placeholder="Type a message..."
          className="flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
        />
        <button
          onClick={send}
          disabled={isSending || !draft.trim()}
          className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
        >
          <Send className="h-4 w-4" /> Send
        </button>
      </div>
    </div>
  );
}
