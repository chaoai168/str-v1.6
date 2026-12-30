import { GuestCheckinApp } from '@/components/checkin/GuestCheckinApp';

export default async function CheckinTokenPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string }>;
}) {
  const { token } = await params;
  const sp = await searchParams;
  return <GuestCheckinApp initialToken={token} initialLang={sp?.lang} />;
}
