import { randomUUID } from 'node:crypto';
import type {
  MigrationExecutionResult,
  MigrationPlan,
  MigrationReport,
  MigrationReportVerdict,
  ValidationReport,
} from '@databridge/contracts';

export function generateMigrationReport(
  plan: MigrationPlan,
  execution: MigrationExecutionResult,
  validation?: ValidationReport,
): MigrationReport {
  let verdict: MigrationReportVerdict;

  if (execution.status === 'cancelled') {
    verdict = 'CANCELLED';
  } else if (execution.status === 'failed') {
    verdict = 'FAILED';
  } else if (plan.mode === 'dry-run') {
    verdict = 'DRY_RUN_PASSED';
  } else if (validation && !validation.passed) {
    verdict = 'VALIDATION_FAILED';
  } else {
    verdict = 'SUCCESS';
  }

  return {
    reportId: randomUUID(),
    planId: plan.planId,
    mode: plan.mode,
    verdict,
    generatedAt: new Date().toISOString(),
    planSummary: {
      batchSize: plan.batchSize,
      totalSteps: plan.steps.length,
      planWarnings: plan.warnings.length,
    },
    execution,
    ...(validation ? { validation } : {}),
    plan: {
      planId: plan.planId,
      mode: plan.mode,
      batchSize: plan.batchSize,
      createdAt: plan.createdAt,
    },
  };
}

export function formatMigrationReportMarkdown(report: MigrationReport): string {
  const lines: string[] = [
    `# DataBridge Migration Report`,
    '',
    `- **Report ID**: \`${report.reportId}\``,
    `- **Plan ID**: \`${report.planId}\``,
    `- **Mode**: \`${report.mode}\``,
    `- **Verdict**: **${report.verdict}**`,
    `- **Duration**: ${report.execution.durationMs} ms`,
    '',
    '## Table Summary',
    '',
    '| Source | Target | Status | Read | Inserted | Matched | Updated | Skipped | Failed |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  for (const t of report.execution.tables) {
    lines.push(
      `| \`${t.sourceTable}\` | \`${t.targetTable}\` | ${t.status} | ${t.rowsRead} | ${t.rowsInserted ?? t.rowsWritten} | ${t.rowsMatched ?? 0} | ${t.rowsUpdated ?? 0} | ${t.rowsSkipped ?? 0} | ${t.rowsFailed} |`,
    );
  }

  if (report.validation) {
    lines.push(
      '',
      '## Post-Migration Validation',
      '',
      `- **Passed**: ${report.validation.passed ? 'YES' : 'NO'}`,
      `- **Tables Checked**: ${report.validation.summary.totalTablesChecked} (${report.validation.summary.tablesPassed} passed, ${report.validation.summary.tablesFailed} failed)`,
      `- **Errors**: ${report.validation.summary.totalErrors}, **Warnings**: ${report.validation.summary.totalWarnings}`,
    );

    if (report.validation.issues.length > 0) {
      lines.push('', '### Validation Issues', '');
      for (const issue of report.validation.issues) {
        lines.push(
          `- **[${issue.severity.toUpperCase()}] \`${issue.code}\`** (${issue.table}${issue.column ? `.${issue.column}` : ''}): ${issue.message}`,
        );
      }
    }
  }

  return lines.join('\n');
}
