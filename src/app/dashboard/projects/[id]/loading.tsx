// Phase P3: skeleton shown while a project page loads.
export default function ProjectLoading() {
  return (
    <main className="relative mx-auto max-w-5xl space-y-6 px-4 py-10 sm:px-6" aria-label="Loading project">
      <div className="skeleton h-10 w-2/3" />
      <div className="skeleton h-40" />
      {[0, 1].map((i) => (
        <div key={i} className="skeleton h-72" />
      ))}
    </main>
  );
}
