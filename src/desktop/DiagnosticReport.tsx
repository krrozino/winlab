"use client";

import React, { useState } from "react";
import { downloadBlob } from "@/lib/web-download";
import { MachineInventoryDto, PolicyStateSummaryDto } from "./contracts";
import {
  buildDiagnosticReport,
  diagnosticReportFileName,
  PreflightSnapshot,
  serializeDiagnosticReport
} from "./diagnostic-report";

export interface DiagnosticReportProps {
  mode: "Demo" | "Real";
  inventory: MachineInventoryDto | null;
  policySummary: PolicyStateSummaryDto | null;
  preflightData: PreflightSnapshot | null;
  targetUserSid?: string | null;
  isScanning?: boolean;
  scanError?: string | null;
}

const cardStyle: React.CSSProperties = {
  background: "var(--panel)",
  border: "1px solid var(--border)",
  borderRadius: 12,
  padding: 18,
  flex: 1,
  minWidth: 240
};

const metricRowStyle: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  gap: 12,
  padding: "7px 0",
  borderBottom: "1px solid rgba(255,255,255,0.06)",
  fontSize: 13
};

function MetricRow({ label, value, unavailable = false }: { label: string; value: string; unavailable?: boolean }) {
  return (
    <div style={metricRowStyle}>
      <span style={{ color: "var(--muted)" }}>{label}</span>
      <strong style={{ color: unavailable ? "var(--warning)" : "var(--text)" }}>{value}</strong>
    </div>
  );
}

function StatusChip({ label, tone }: { label: string; tone: "success" | "warning" | "danger" }) {
  const colors = { success: "var(--success)", warning: "var(--warning)", danger: "var(--danger)" };
  return (
    <span
      style={{
        background: "var(--panel-2)",
        border: `1px solid ${colors[tone]}`,
        color: colors[tone],
        borderRadius: 999,
        padding: "4px 12px",
        fontSize: 12,
        fontWeight: 700
      }}
    >
      {label}
    </span>
  );
}

export function DiagnosticReport({
  mode,
  inventory,
  policySummary,
  preflightData,
  targetUserSid = null,
  isScanning = false,
  scanError = null
}: DiagnosticReportProps) {
  const [feedback, setFeedback] = useState<{ tone: "neutral" | "danger"; message: string } | null>(null);

  const reportInput = { mode, inventory, policySummary, preflight: preflightData, targetUserSid };
  const { report, isComplete } = buildDiagnosticReport({ ...reportInput, generatedAt: new Date().toISOString() });
  const hasAnyData = report.system !== null || report.policySummary !== null || report.preflight !== null;
  const hasOriginConflict = report.originIntegrity !== "CONSISTENT";
  const canExport = isComplete && !hasOriginConflict && !isScanning && !scanError;

  function handleExport() {
    const current = buildDiagnosticReport({ ...reportInput, generatedAt: new Date().toISOString() });
    if (!canExport || !current.isComplete) {
      setFeedback({ tone: "danger", message: "Exportação indisponível: dados insuficientes ou consulta em andamento." });
      return;
    }
    try {
      const fileName = diagnosticReportFileName(current.report);
      downloadBlob(fileName, new Blob([serializeDiagnosticReport(current.report)], { type: "application/json" }));
      setFeedback({ tone: "neutral", message: `Download solicitado: ${fileName}. Confira os downloads do navegador.` });
    } catch {
      setFeedback({ tone: "danger", message: "Não foi possível solicitar o download do relatório." });
    }
  }

  const isDemo = mode === "Demo";

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <div>
          <h2 style={{ fontSize: 20, marginBottom: 4 }}>Relatório de Diagnóstico</h2>
          <small style={{ color: "var(--muted)", fontSize: 12 }}>
            Consolidação somente leitura do inventário, das políticas e do preflight. Nenhuma alteração é aplicada.
          </small>
        </div>
        {hasOriginConflict ? (
          <span
            role="status"
            aria-label="Inconsistência de origem: dados de demonstração recebidos no modo Real"
            style={{
              background: "rgba(255, 107, 107, 0.12)",
              border: "2px solid var(--danger)",
              color: "var(--danger)",
              borderRadius: 10,
              padding: "8px 14px",
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: "0.04em",
              textTransform: "uppercase"
            }}
          >
            DADOS INCONSISTENTES — ORIGEM NÃO CONFIÁVEL
          </span>
        ) : mode === "Real" && (!report.system || scanError) ? (
          <span role="status">MODO REAL — DIAGNÓSTICO INDISPONÍVEL</span>
        ) : (
          <span
            role="status"
            aria-label={isDemo ? "Origem do relatório: modo demonstração" : "Origem do relatório: máquina real"}
          style={{
            background: isDemo ? "rgba(255, 122, 24, 0.12)" : "rgba(83, 209, 138, 0.12)",
            border: `2px solid ${isDemo ? "var(--accent)" : "var(--success)"}`,
            color: isDemo ? "var(--accent)" : "var(--success)",
            borderRadius: 10,
            padding: "8px 14px",
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: "0.04em",
            textTransform: "uppercase"
          }}
        >
            {isDemo ? "MODO DEMONSTRAÇÃO — DADOS FICTÍCIOS" : "MODO REAL — DIAGNÓSTICO DESTA MÁQUINA"}
          </span>
        )}
      </div>

      {hasOriginConflict ? (
        <div
          role="alert"
          style={{ background: "var(--panel)", border: "1px solid var(--danger)", borderRadius: 12, padding: 20, marginBottom: 16 }}
        >
          <strong style={{ color: "var(--danger)" }}>Inconsistência de origem detectada</strong>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: "8px 0 0" }}>
            O modo Real recebeu dados de demonstração (isMock). Este relatório não representa um diagnóstico desta máquina
            e a exportação permanece bloqueada até que uma consulta real seja concluída.
          </p>
        </div>
      ) : null}

      {scanError ? (
        <div
          role="alert"
          style={{ background: "var(--panel)", border: "1px solid var(--danger)", borderRadius: 12, padding: 20, marginBottom: 16 }}
        >
          <strong style={{ color: "var(--danger)" }}>Falha na consulta de diagnóstico</strong>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: "8px 0 0" }}>{scanError}</p>
        </div>
      ) : null}

      {isScanning && !hasAnyData ? (
        <div
          role="status"
          aria-live="polite"
          style={{ background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 12, padding: 20, marginBottom: 16 }}
        >
          <strong style={{ color: "var(--accent-2)" }}>Carregando diagnóstico…</strong>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: "8px 0 0" }}>
            Consultando inventário, políticas e preflight via IPC. A exportação permanece desabilitada até a conclusão.
          </p>
        </div>
      ) : null}

      {!isScanning && !hasAnyData && !scanError ? (
        <div
          role="status"
          style={{ background: "var(--panel)", border: "1px solid var(--border)", borderRadius: 12, padding: 20, marginBottom: 16 }}
        >
          <strong style={{ color: "var(--muted)" }}>Nenhum dado disponível</strong>
          <p style={{ color: "var(--muted)", fontSize: 13, margin: "8px 0 0" }}>
            Nenhuma consulta de inventário, políticas ou preflight foi concluída nesta sessão. O relatório e a exportação
            permanecem indisponíveis até que os dados sejam obtidos.
          </p>
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "stretch" }}>
        <div style={cardStyle}>
          <h3 style={{ fontSize: 14, marginBottom: 10 }}>Informações do Computador</h3>
          {report.system ? (
            <>
              <MetricRow label="Sistema operacional" value={report.system.operatingSystem} />
              <MetricRow label="Versão" value={report.system.version || "Indisponível"} unavailable={!report.system.version} />
              <MetricRow label="Build" value={report.system.build} />
              <MetricRow label="Arquitetura" value={report.system.architecture || "Indisponível"} unavailable={!report.system.architecture} />
            </>
          ) : (
            <MetricRow label="Sistema operacional" value="Indisponível" unavailable />
          )}
        </div>

        <div style={cardStyle}>
          <h3 style={{ fontSize: 14, marginBottom: 10 }}>Métricas de Inventário</h3>
          {report.inventoryMetrics ? (
            <>
              <MetricRow label="Discos" value={String(report.inventoryMetrics.diskCount)} />
              <MetricRow
                label="Capacidade total"
                value={`${report.inventoryMetrics.totalCapacityGb} GB`}
              />
              <MetricRow label="Espaço livre total" value={`${report.inventoryMetrics.totalFreeGb} GB`} />
              <MetricRow label="Aplicativos detectados" value={String(report.inventoryMetrics.detectedAppsCount)} />
              <MetricRow label="Aplicativos instalados" value={String(report.inventoryMetrics.installedAppsCount)} />
              <MetricRow label="Usuários locais" value={String(report.inventoryMetrics.localUsersTotal)} />
              <MetricRow label="— Administradores" value={String(report.inventoryMetrics.localUsersAdministrators)} />
              <MetricRow label="— Usuários comuns" value={String(report.inventoryMetrics.localUsersStandard)} />
            </>
          ) : (
            <MetricRow label="Inventário" value="Indisponível" unavailable />
          )}
        </div>

        <div style={cardStyle}>
          <h3 style={{ fontSize: 14, marginBottom: 10 }}>Estado das Políticas</h3>
          {report.policySummary ? (
            <>
              <MetricRow label="Total de políticas" value={String(report.policySummary.totalPolicies)} />
              <MetricRow label="Aplicadas" value={String(report.policySummary.applied)} />
              <MetricRow label="Não configuradas" value={String(report.policySummary.notConfigured)} />
              <MetricRow label="Pendentes de ação" value={String(report.policySummary.pendingAction)} />
              {report.policySummary.groupPolicy && (
                <>
                  <MetricRow label="Sem verificação local conclusiva" value={String(report.policySummary.unverified)} />
                  <MetricRow label="Políticas de grupo (GPO)" value="Indisponíveis nesta leitura local" unavailable />
                </>
              )}
            </>
          ) : (
            <MetricRow label="Políticas" value="Indisponível" unavailable />
          )}
        </div>

        <div style={cardStyle}>
          <h3 style={{ fontSize: 14, marginBottom: 10 }}>Prontidão do Ambiente</h3>
          {report.preflight ? (
            <>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
                <StatusChip
                  label={report.preflight.status}
                  tone={report.preflight.status.toUpperCase() === "PASS" ? "success" : report.preflight.status.toUpperCase() === "BLOCK" ? "danger" : "warning"}
                />
              </div>
              <MetricRow
                label="Readiness Score"
                value={report.preflight.readinessScore === null ? "Indisponível" : `${report.preflight.readinessScore}/100`}
                unavailable={report.preflight.readinessScore === null}
              />
              <MetricRow label="PASS" value={String(report.preflight.pass)} />
              <MetricRow label="WARN" value={String(report.preflight.warn)} />
              <MetricRow label="BLOCK" value={String(report.preflight.block)} />
              {report.preflight.observedAt && (
                <MetricRow label="Inventário local consultado em UTC" value={report.preflight.observedAt} />
              )}
            </>
          ) : (
            <MetricRow label="Preflight" value="Indisponível" unavailable />
          )}
        </div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", marginTop: 20 }}>
        <button
          type="button"
          onClick={handleExport}
          disabled={!canExport}
          aria-disabled={!canExport}
          style={{
            background: canExport ? "var(--accent)" : "var(--panel-2)",
            color: canExport ? "#0b0d10" : "var(--muted)",
            border: "1px solid",
            borderColor: canExport ? "var(--accent)" : "var(--border)",
            borderRadius: 10,
            padding: "10px 20px",
            fontWeight: 700,
            fontSize: 13,
            cursor: canExport ? "pointer" : "not-allowed"
          }}
        >
          Exportar relatório
        </button>
        {!canExport ? (
          <small style={{ color: "var(--muted)", fontSize: 12 }}>
            {hasOriginConflict
              ? "Exportação bloqueada: inconsistência de origem detectada (dados de demonstração no modo Real)."
              : isComplete
                ? "Exportação indisponível durante carregamento ou falha de consulta."
                : "A exportação exige inventário, políticas e preflight disponíveis e válidos."}
          </small>
        ) : null}
        <span role="status" aria-live="polite" style={{ fontSize: 12 }}>
          {feedback ? <strong style={{ color: feedback.tone === "neutral" ? "var(--muted)" : "var(--danger)" }}>{feedback.message}</strong> : null}
        </span>
      </div>
    </div>
  );
}
