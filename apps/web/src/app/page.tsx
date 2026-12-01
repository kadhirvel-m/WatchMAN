import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth/session';
import { homeFor } from '@/lib/nav';

export default async function Home() {
  const { me } = await requireSession();
  redirect(homeFor(me.permissions, me.view_as !== null));
}
