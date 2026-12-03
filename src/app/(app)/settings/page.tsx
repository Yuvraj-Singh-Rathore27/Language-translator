import { SettingsForm } from '@/components/SettingsForm';
import { requireSessionUser } from '@/server/session';

export const metadata = { title: 'Settings · Live Translator' };

export default async function SettingsPage() {
  const user = await requireSessionUser('/settings');
  return (
    <div className="stack">
      <h1>Settings</h1>
      <SettingsForm user={user} />
    </div>
  );
}
