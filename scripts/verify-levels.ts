import { CAMPAIGN_LEVELS } from '../src/levels/catalog';
import { solveLevel } from '../src/core/solver';

let passed = 0;
let underBudget = 0;
const failures: string[] = [];

console.log(`Verifying all ${CAMPAIGN_LEVELS.length} Bridge VR campaign levels with FERS Solver + XPBD Physics...\n`);

for (const level of CAMPAIGN_LEVELS) {
  const t0 = performance.now();
  const sol = solveLevel(level);
  const dtMs = Math.round(performance.now() - t0);
  const budgetOk = sol.simCost <= level.budget;
  const status = sol.verifiedByPhysics && budgetOk ? 'PASS' : sol.verifiedByPhysics ? 'OVER' : 'FAIL';

  if (sol.verifiedByPhysics) passed++;
  if (sol.verifiedByPhysics && budgetOk) underBudget++;
  if (!sol.verifiedByPhysics || !budgetOk) {
    failures.push(
      `#${level.index} ${level.id} (${level.name}): ${status} | cost=$${sol.simCost}/$${level.budget} | stress=${Math.round(sol.simPeakStress * 100)}% | ${sol.notes.join(' ; ')}`,
    );
  }

  console.log(
    `[${status}] #${String(level.index).padStart(2, '0')} ${level.id} ${level.name.padEnd(24)} | ${sol.archetype.padEnd(30)} | $${String(sol.simCost).padStart(6)}/$${String(level.budget).padEnd(6)} | stress ${String(Math.round(sol.simPeakStress * 100)).padStart(3)}% | ${dtMs}ms`,
  );
}

console.log(
  `\nSummary: ${passed}/${CAMPAIGN_LEVELS.length} physics-verified, ${underBudget}/${CAMPAIGN_LEVELS.length} under budget.`,
);

if (failures.length > 0) {
  console.error('\nLevels needing tuning:');
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
