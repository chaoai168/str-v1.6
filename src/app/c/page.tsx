export default function CheckinFallbackPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
      <div className="rounded-xl border border-[#E2DCD1] bg-white p-6 shadow-xs">
        <p className="text-xs font-semibold tracking-widest text-[#1B365D] uppercase">
          Hokkaido Seasons
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-[#14191F]">
          Guest Pre-Arrival Check-In
        </h1>
        <p className="mt-2 text-sm text-[#4E5968]">
          Please open the personal check-in link sent in your booking message.
        </p>
      </div>
    </main>
  );
}
