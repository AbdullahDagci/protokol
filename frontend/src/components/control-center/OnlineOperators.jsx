export default function OnlineOperators({ operators, currentUser }) {
  const all = [...(operators || [])];
  // Kendimizi de ekleyelim (yoksa)
  if (currentUser && !all.some(o => o.userId === currentUser.id)) {
    all.unshift({ userId: currentUser.id, name: currentUser.name, joinedAt: new Date().toISOString() });
  }

  return (
    <div className="cc2-ops-row">
      {all.map(op => (
        <div key={op.userId} className="cc2-op-chip">
          <div className="cc2-op-avatar" style={{ background: getColor(op.name) }}>
            {op.name ? op.name.split(' ').map(w => w[0]).join('').toUpperCase().slice(0, 2) : '?'}
          </div>
          <span className="cc2-op-name">{op.name?.split(' ')[0] || '?'}</span>
          <span className="cc2-op-dot" />
        </div>
      ))}
    </div>
  );
}

function getColor(name) {
  const colors = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#ef4444'];
  let hash = 0;
  for (let i = 0; i < (name || '').length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
}
