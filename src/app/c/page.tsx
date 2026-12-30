import { GuestCheckinApp } from '@/components/checkin/GuestCheckinApp';

export default async function CheckinFallbackPage({
  searchParams,
}: {
  searchParams: Promise<{ lang?: string }>;
}) {
  const sp = await searchParams;
  return <GuestCheckinApp initialLang={sp?.lang} />;
}
