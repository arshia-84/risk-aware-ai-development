// Phase P3: skeleton shown while /dashboard/inbox data loads.
export default function InboxLoading() {
  return (
    <main className="relative mx-auto max-w-3xl space-y-6 px-4 py-10 sm:px-6" aria-label="Loading inbox">
      <div className="skeleton h-9 w-40" />
      <div className="skeleton h-10 w-72" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="skeleton h-32" />
      ))}
    </main>
  );
}
