export function DashboardSkeleton() {
  return (
    <div className="stagger">
      <div className="page-header">
        <div className="skeleton-line h-8 w-1/3" />
        <div className="skeleton-line w-1/2" style={{ marginTop: 12 }} />
      </div>

      <div className="card-grid">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="skeleton-card">
            <div className="skeleton-line w-1/2" style={{ marginBottom: 16 }} />
            <div className="skeleton-line h-8 w-2/3" />
          </div>
        ))}
      </div>

      <div style={{ marginTop: 40 }}>
        <div className="skeleton-line w-1/3" style={{ marginBottom: 20, height: 12 }} />
        <div className="skeleton-card">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="skeleton-line w-full" style={{ marginTop: i > 0 ? 12 : 0 }} />
          ))}
        </div>
      </div>
    </div>
  )
}
