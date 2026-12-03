'use client';

import { useRouter } from 'next/navigation';
import { api } from '@/client/api';

export function DeleteEventButton({ eventId }: { eventId: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn btn-danger"
      onClick={async () => {
        if (!window.confirm('Delete this event and its transcripts? This can’t be undone.')) return;
        try {
          await api(`/api/events/${eventId}`, { method: 'DELETE' });
          router.replace('/');
          router.refresh();
        } catch (err) {
          window.alert((err as Error).message);
        }
      }}
    >
      Delete
    </button>
  );
}
