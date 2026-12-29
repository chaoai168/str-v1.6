import { GuestCheckinApp } from '@/components/checkin/GuestCheckinApp';

export default async function CheckinTokenPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <GuestCheckinApp initialToken={token} />;
}
