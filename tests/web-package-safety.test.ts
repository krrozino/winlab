import assert from "node:assert/strict";
import test from "node:test";

import { defaultConfig } from "../src/lib/default-config";
import {
  generateAuditScript,
  generateMaintenanceScript,
  generateRollbackScript,
  generateSetupScript,
  generateUnlockWallpaperScript,
  generateVerifyScript
} from "../src/lib/generator";
import {
  DEFAULT_NETWORK_SHARE,
  generateShareClientScript,
  generateShareDiagnosticsScript,
  generateShareServerScript,
  isSensitiveShareRootPath,
  validateNetworkShare
} from "../src/lib/network-share";
import {
  generateLauncherCmdScript,
  generateRollbackCmdScript
} from "../src/lib/package-integrity";
import { psCommentText, psString } from "../src/lib/powershell";
import { generatePreflightScript } from "../src/lib/preflight-script";
import type { Config } from "../src/lib/types";

test("SMB: rejeita diretórios sensíveis do Windows, travessia e contas reservadas/administrativas", () => {
  const basePlan = { ...DEFAULT_NETWORK_SHARE, server: "PC-SERVIDOR" };

  const sensitiveRoots = [
    "C:\\",
    "C:\\Windows",
    "C:\\Windows\\System32",
    "C:\\Program Files",
    "C:\\Program Files\\WinLab",
    "C:\\Program Files (x86)\\WinLab",
    "C:\\ProgramData",
    "C:\\ProgramData\\WinLab",
    "C:\\Users",
    "C:\\Users\\Aluno\\Compartilhado",
    "D:\\Recovery",
    "D:\\$Recycle.Bin",
    "C:\\System Volume Information",
    "C:\\WinLab\\..\\outro",
    "C:\\WinLab\\.\\Alunos",
    "C:\\WinLab\\\\Alunos",
    "C:/WinLab/Alunos",
    " C:\\WinLab\\Alunos",
    "C:\\WinLab\\Alunos\n"
  ];

  for (const rootPath of sensitiveRoots) {
    assert.ok(
      validateNetworkShare({ ...basePlan, rootPath }).length > 0,
      `Deveria rejeitar rootPath inseguro: ${JSON.stringify(rootPath)}`
    );
    assert.throws(() => generateShareServerScript({ ...basePlan, rootPath }));
  }

  assert.equal(isSensitiveShareRootPath("C:\\WinLab\\Alunos"), false);
  assert.equal(isSensitiveShareRootPath("D:\\Laboratorio\\TurmaA"), false);

  const reservedAccounts = [
    "Administrator",
    "Administrador",
    "Guest",
    "Convidado",
    "Everyone",
    "Todos",
    "SYSTEM",
    "LocalService",
    "NetworkService",
    "DefaultAccount",
    "WDAGUtilityAccount"
  ];

  for (const account of reservedAccounts) {
    assert.ok(
      validateNetworkShare({
        ...basePlan,
        model: "per_student",
        studentAccounts: [account]
      }).length > 0,
      `Deveria rejeitar conta reservada: ${account}`
    );
  }
});

test("SMB: preserva SYSTEM e Administradores, valida antes de mutar e isola pastas no Windows", () => {
  const plan = {
    ...DEFAULT_NETWORK_SHARE,
    server: "PC-SERVIDOR",
    model: "per_student" as const,
    studentAccounts: ["Aluno01", "Aluno02"]
  };
  const script = generateShareServerScript(plan);

  assert.match(script, /S-1-5-18/);
  assert.match(script, /S-1-5-32-544/);
  assert.match(script, /S-1-5-11/);
  assert.match(script, /ReparsePoint/);
  assert.match(script, /Assert-AppliedDirectoryAcl/);
  assert.match(script, /\$smbMutationStarted = \$true/);
});

test("PowerShell: profileName e entradas de usuário com aspas, expressões, caminhos e multilinha são tratados como dados", () => {
  const sentinelPath = "C:\\Temp\\winlab-inj.txt";

  const adversarialProfiles = [
    `Lab 'Simples' & "Duplas"`,
    `Lab com aspas curvas ‘esquerda’ ’direita’ ‚baixa‚ ‛alta‛ “duplas”`,
    `Lab $(New-Item -Path '${sentinelPath}' -ItemType File) $env:USERNAME \${env:COMPUTERNAME}`,
    "Lab `n`r ; Start-Process calc.exe | Out-Null & whoami",
    `C:\\Program Files (x86)\\Lab's "App"\\bin $(1+1)`,
    `Lab #>\nNew-Item -Path '${sentinelPath}' -ItemType File\n<# Multilinha`
  ];

  assert.equal(psCommentText("A\r\n#>\n<#B").includes("#>"), false);
  assert.equal(psCommentText("A\r\n#>\n<#B").includes("\n"), false);

  for (const profileName of adversarialProfiles) {
    const cfg: Config = {
      ...defaultConfig,
      profileName,
      customAllowedPaths: [
        `C:\\Apps\\O'Reilly\\Tool $(1).exe`,
        `C:\\Apps\\Curly’s\\run.exe`
      ],
      blockedUrls: [`https://example.com/q='a"&b=$(1)`],
      allowedUrls: [`https://ok.local/$(calc)#>`]
    };

    const scripts = [
      { name: "setup.ps1", content: generateSetupScript(cfg) },
      { name: "rollback.ps1", content: generateRollbackScript(cfg) },
      { name: "liberar-wallpaper.ps1", content: generateUnlockWallpaperScript(cfg) },
      { name: "audit.ps1", content: generateAuditScript(cfg) },
      { name: "verify.ps1", content: generateVerifyScript(cfg) },
      { name: "maintenance.ps1", content: generateMaintenanceScript(cfg) },
      { name: "preflight.ps1", content: generatePreflightScript(cfg) }
    ];

    for (const script of scripts) {
      assert.doesNotMatch(
        script.content,
        /Write-Host\s+\("Perfil:\s+[^"{]/,
        `${script.name} não deve interpolar profileName diretamente em Write-Host`
      );
      assert.ok(
        script.content.includes(`$ProfileName = ${psString(profileName)}`),
        `${script.name} deve armazenar $ProfileName como literal single-quoted`
      );
    }
  }

  // Teste negativo: enums inválidos não podem ser injetados programaticamente
  assert.throws(() =>
    generateSetupScript({
      ...defaultConfig,
      enforcementMode: 'AuditOnly"; Start-Process calc #' as unknown as Config["enforcementMode"]
    })
  );
  assert.throws(() =>
    generateSetupScript({
      ...defaultConfig,
      browserUrlMode: 'Unrestricted"; Start-Process calc #' as unknown as Config["browserUrlMode"]
    })
  );
  assert.throws(() =>
    generateMaintenanceScript({
      ...defaultConfig,
      profileCleanupMode: 'Off"; Start-Process calc #' as unknown as Config["profileCleanupMode"]
    })
  );
});

test("PowerShell: scripts SMB também aceitam nomes e caminhos válidos sem interpolação insegura", () => {
  const client = generateShareClientScript({
    ...DEFAULT_NETWORK_SHARE,
    server: "PC-01",
    rootPath: "C:\\WinLab\\Lab (Turma-A)\\Alunos"
  });
  const diag = generateShareDiagnosticsScript({
    ...DEFAULT_NETWORK_SHARE,
    server: "PC-01",
    rootPath: "C:\\WinLab\\Lab (Turma-A)\\Alunos"
  });
  assert.match(client, /\$server = 'PC-01'/);
  assert.match(diag, /\$server = 'PC-01'/);
});

// ============================================================================
// TAREFA 3 — LAUNCHERS CMD
// ============================================================================

test("Launchers CMD: preservam SHA-256, UAC sob demanda e sanitizam profileName", () => {
  const dirtyConfig: Config = {
    ...defaultConfig,
    profileName: 'Lab & calc.exe | dir ^ %PATH% (teste) "1" \r\n echo HACKED'
  };
  const launcher = generateLauncherCmdScript(dirtyConfig);
  const rollbackLauncher = generateRollbackCmdScript(dirtyConfig);

  assert.doesNotMatch(launcher, /[\r\n]echo HACKED/);
  assert.doesNotMatch(rollbackLauncher, /[\r\n]echo HACKED/);
  const titleLine = launcher.split("\r\n").find((l) => l.startsWith("title ")) ?? "";
  assert.doesNotMatch(titleLine, /[&|<>^%"!\r\n]/);
  assert.match(launcher, /verify-package\.ps1/);
  assert.match(rollbackLauncher, /verify-package\.ps1/);
  assert.match(launcher, /-Verb RunAs/);
  assert.match(rollbackLauncher, /-Verb RunAs/);
  assert.match(launcher, /verify\.ps1" -PostApply/);
  assert.match(launcher, /exit \/b 3/);
  assert.match(launcher, /exit \/b 5/);
  assert.match(rollbackLauncher, /exit \/b 4/);
  assert.match(rollbackLauncher, /exit \/b 5/);
  assert.match(rollbackLauncher, /set "WINLAB_EXIT=%errorLevel%"/);
});
