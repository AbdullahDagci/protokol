import BranchCard from './BranchCard';

export default function BranchGrid({ branches, onSelectBranch }) {
  if (!branches?.length) {
    return <div className="cc2-empty">Sube bulunamadi</div>;
  }

  return (
    <div className="cc2-branch-grid">
      {branches.map(branch => (
        <BranchCard key={branch.id} branch={branch} onClick={onSelectBranch} />
      ))}
    </div>
  );
}
