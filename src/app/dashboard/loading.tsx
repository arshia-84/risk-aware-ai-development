// Phase P3: skeleton shown while /dashboard data loads.
export default function DashboardLoading() {
  return (
    <main className="relative mx-auto max-w-6xl space-y-6 px-4 py-10 sm:px-6" aria-label="Loading dashboard">
      <div className="skeleton h-9 w-56" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-24" />
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-44" />
        ))}
      </div>
    </main>
  );
}
