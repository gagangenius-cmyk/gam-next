'use client';

import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiQueryKey, apiSend, ensureSuccess, errorMessage, useApiQuery, withParams } from '@/lib/apiQuery';
import { PanelLoader } from '@/components/ui/skeleton';
import { Send, MessageSquare } from 'lucide-react';
import { getPusherClient, chatChannelName, type ChatPushMessage } from '@/lib/pusherClient';

interface ChatMessage {
  id: number;
  text: string;
  file: string | null;
  fromClient: boolean;
  created: string;
}

interface ClientChatPanelProps {
  leadId: number;
  opportunityId: number;
}

// Two-way channel with the client's own portal chat
// (src/app/api/clientportal/[opportunityId]/conversation) - both sides read/write
// the same crm_client_conversations rows, so a message sent here appears in the
// client's portal immediately and vice versa. Real-time push is via Pusher
// (src/lib/pusherServer.ts / pusherClient.ts) when configured; this poll is
// the fallback/reconciliation path that keeps working either way.
const POLL_INTERVAL_MS = 6000;
const EMPTY_MESSAGES: ChatMessage[] = [];

export default function ClientChatPanel({ leadId, opportunityId }: ClientChatPanelProps) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastCountRef = useRef(0);
  const queryClient = useQueryClient();
  const chatUrl = withParams('/api/admin/operations/client-chat', { leadId, opportunityId });

  const chatQuery = useApiQuery<{ success?: boolean; messages?: ChatMessage[] }>(chatUrl, {
    checkSuccess: true,
    refetchInterval: POLL_INTERVAL_MS,
  });
  const messages = chatQuery.data?.messages ?? EMPTY_MESSAGES;
  const loading = chatQuery.isPending && !chatQuery.isError;

  // Live push on top of the poll above — when configured, new messages
  // arrive here the instant the other side sends, instead of waiting for
  // the next poll tick.
  useEffect(() => {
    const pusher = getPusherClient();
    if (!pusher) return;

    const channel = pusher.subscribe(chatChannelName(opportunityId));
    const handleNewMessage = (message: ChatPushMessage) => {
      queryClient.setQueryData<{ success?: boolean; messages?: ChatMessage[] }>(apiQueryKey(chatUrl), (prev) => {
        const list = prev?.messages ?? [];
        return list.some((m) => m.id === message.id) ? prev : { ...prev, success: true, messages: [...list, message] };
      });
    };
    channel.bind('new-message', handleNewMessage);

    return () => {
      channel.unbind('new-message', handleNewMessage);
      pusher.unsubscribe(chatChannelName(opportunityId));
    };
  }, [opportunityId, chatUrl, queryClient]);

  useEffect(() => {
    if (messages.length !== lastCountRef.current) {
      lastCountRef.current = messages.length;
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages]);

  const sendMutation = useMutation({
    mutationFn: (text: string) =>
      apiSend('/api/admin/operations/client-chat', 'POST', { leadId, opportunityId, text }).then((r) => ensureSuccess(r, 'Failed to send message')),
    onSuccess: () => {
      setDraft('');
      return queryClient.invalidateQueries({ queryKey: apiQueryKey(chatUrl) });
    },
    onError: (error) => window.toast.error(errorMessage(error, 'Failed to send message')),
  });
  const sending = sendMutation.isPending;

  const send = () => {
    const text = draft.trim();
    if (!text || sending) return;
    sendMutation.mutate(text);
  };

  if (loading) {
    return (
      <PanelLoader label="Loading client chat" className="py-16" />
    );
  }

  return (
    <div className="space-y-6">
      <h3 className="text-xl font-semibold text-gray-900">Client Chat</h3>
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-6">
        <p className="text-blue-800">Messages here go straight to the client&apos;s own portal chat, and their replies show up here — no separate sync step.</p>
      </div>

      <div className="flex h-96 flex-col rounded-lg border border-gray-200">
        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.length === 0 && (
            <div className="flex h-full flex-col items-center justify-center text-center text-sm text-gray-400">
              <MessageSquare size={28} className="mb-2 text-gray-300" />
              No messages yet. Say hello.
            </div>
          )}
          {messages.map((message) => (
            <div key={message.id} className={`flex ${message.fromClient ? 'justify-start' : 'justify-end'}`}>
              <div
                className={`max-w-[75%] rounded-lg px-3 py-2 text-sm ${
                  message.fromClient
                    ? 'bg-gray-100 text-gray-900'
                    : 'bg-blue-600 text-white'
                }`}
              >
                <p className="whitespace-pre-wrap break-words">{message.text}</p>
                {message.file && (
                  <a href={message.file} target="_blank" rel="noreferrer" className={`mt-1 block text-xs underline ${message.fromClient ? 'text-blue-700' : 'text-blue-100'}`}>
                    View attachment
                  </a>
                )}
                <p className={`mt-1 text-[10px] ${message.fromClient ? 'text-gray-400' : 'text-blue-100'}`}>
                  {message.fromClient ? 'Client' : 'You'} · {new Date(message.created).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}
                </p>
              </div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>

        <div className="flex items-center gap-2 border-t border-gray-200 p-3">
          <input
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
            placeholder="Type a message to the client..."
            className="flex-1 rounded-lg border border-gray-300 px-4 py-2 focus:ring-2 focus:ring-blue-500"
          />
          <button
            onClick={send}
            disabled={sending || !draft.trim()}
            className="flex items-center gap-1 rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:bg-blue-400"
          >
            <Send size={16} />
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
