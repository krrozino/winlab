# Isolamento dos testes nativos do WinLab

A solução `desktop/WinLab.sln` e o projeto `desktop/tests/WinLab.Tests/WinLab.Tests.csproj` executam contratos com fixtures, inclusive quando o comando não tem filtro. A suíte de integração fica fora da solução em `desktop/tests/WinLab.NativeTests/WinLab.NativeTests.csproj`. A descoberta pode listar seus casos sem consultar a máquina. O construtor de cada classe nativa exige autorização antes de instanciar scanners ou ler dados de diagnóstico.

| Entrada | Acesso do teste | Limite |
| --- | --- | --- |
| `WindowsScannerTests` nativo | Versão, discos, TPM, contas, aplicativos e caminhos do catálogo, também pelo scanner integrado | Somente leitura na VM aprovada |
| `InstalledEnvironmentTests` | Estado do canal de atualização e inventário local de SMB e unidades mapeadas | VM sem acesso à rede produtiva ou mapeamentos reais. Os leitores são chamados diretamente, sem iniciar o agente ou executor |
| `RegistryReaderTests` | Leitura do `REG_EXPAND_SZ` de uma fixture preexistente no perfil de teste | A suíte lê o registro. A captura de baseline e o round-trip usam registro em memória na suíte padrão |
| `WinLab.Tests` | DTOs, transportes, resultados de política e persistência temporária com dados sintéticos. Probes falsos injetados em caminhos que aceitam hosts Windows | Asserções nativas ficam no projeto separado. Carregar o perfil de armazenamento antes de executar, para manter os temporários em D: |
| `tests/web-package-safety.test.ts` | Contratos estáticos de scripts gerados, citados como entradas e texto de saída | A glob padrão de `npm test` seleciona somente os arquivos diretamente em `tests/` |
| `tests/native/web-package-safety.windows.test.ts` | Harness Windows preservado. Invoca PowerShell e cmd, cria junction e altera ACL de fixture, e exercita rollback com comandos substituídos | Fora do padrão e bloqueado explicitamente. O comprovante de leitura .NET não libera esses efeitos |

## Admissão

O teste exige um comprovante assinado pelo emissor aprovado, com finalidade somente leitura, UUID da VM, SID da conta de teste e validade máxima de oito horas. O runner recebe a autorização compacta em `WINLAB_NATIVE_TEST_PERMIT` no formato `base64(payload JSON).base64(assinatura ECDSA SHA-256 em IEEE P1363)`. O JSON usa `purpose`, `guestId`, `accountSid`, `issuedAt` e `expiresAt`. A finalidade é `winlab-native-readonly-v1`. O valor da variável e os identificadores não devem aparecer em logs.

Somente após verificar autorização, prazo e assinatura com a chave pública fixada no código, a entrada faz uma consulta local de identidade por WMI, usando `Win32_ComputerSystemProduct`, e verifica arquitetura Windows x64, modelo de convidado Hyper‑V, UUID, SID e ausência de elevação. O comprovante é emitido somente após a coordenação confirmar isolamento, licença, conta de teste e ausência de acesso a dados de produção. UUID e modelo são verificações contra enganos operacionais e dependem de um hipervisor confiável.

O repositório ainda não tem chave pública aprovada. Até o cadastro revisado da chave e a identificação da VM, a entrada nativa falha com `WINLAB_NATIVE_TESTS_BLOCKED` sem chamar o probe de identidade. Valores de opt-in, permissões de CI e propriedades MSBuild não substituem o comprovante. A validação da autorização é exercitada com chaves efêmeras e probes fictícios na suíte padrão.

## Roteiro após autorização e revisão

1. A coordenação confirma a VM Windows x64 Hyper‑V licenciada, snapshot descartável, WebView2 existente, conta padrão, isolamento da rede e perfil com dados sintéticos. O emissor fixa sua chave pública por alteração revisada.
2. Se for executar o teste de registro, disponibilize uma fixture preexistente dessa VM. O perfil de teste precisa conter o valor expansível `TestExpandPath` sob `HKCU\Software\WinLab\NativeTestFixture`, com conteúdo literal `%SystemRoot%\System32\winlab-test.exe`. Criar a fixture é uma preparação separada e não faz parte da execução da suíte.
3. Com a autorização entregue apenas à sessão da VM, execute `dotnet test desktop/tests/WinLab.NativeTests/WinLab.NativeTests.csproj -c Release`. O teste de integração via WebView2 segue o [protocolo de homologação](windows-vm-validation-protocol.md), em DEMO ou com ponte sintética aprovada desde a inicialização.
4. Registre resultado, SHA e tipo de ambiente, mantendo o comprovante e o inventário fora dos logs e artefatos compartilhados.

## CI e outros pontos de entrada

- A etapa C# da CI chama `dotnet test desktop/WinLab.sln` e não descobre o projeto nativo. O build da solução compila Desktop e Executor sem executar seus pontos de entrada. Os workflows não foram alterados neste incremento.
- `npm test` preserva as validações estáticas de SMB, PowerShell e launchers. Os quatro cenários que chamam executáveis Windows foram preservados no harness separado. A autorização desse harness fica para um recorte de revisão próprio, com comandos e caminhos confinados a uma VM descartável.
- A etapa PowerShell 7 usa `-ParserOnly`. A etapa 5.1 executa prévias, preflight Windows real e verificadores de integridade em fixtures. Separe parser/contratos testáveis com mocks dos probes de estação antes de ampliar sua execução fora do runner aprovado.
- A verificação do payload Inno executa o instalador silencioso, escreve em Program Files e HKLM no runner e lê o hash registrado. É um ensaio de instalação separado do escopo somente leitura. Em revisão própria, proponha uma verificação estática do payload como padrão e um job de instalação explícito, em VM descartável autorizada.
- A publicação por tag compila e empacota o Desktop e o helper. A abertura do aplicativo cria um perfil WebView2 e pode pedir REAL na inicialização. O executor pode abrir seu canal nativo quando iniciado. Esses fluxos de produto e o instalador não passam pela suíte .NET e exigem o roteiro próprio de homologação.
