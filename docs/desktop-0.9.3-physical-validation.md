# Homologação física do WinLab Desktop 0.9.3

A aprovação do piloto depende da validação em um computador Windows não crítico da Microlins. A CI valida o código, as versões e o pacote Inno. O computador de destino fornece a evidência de autorização, gerenciamento e política de senhas em uso.

## Coleta somente leitura

1. Na sessão Windows que encontrou o bloqueio, abra o WinLab e anote a versão, o canal de instalação (Inno por máquina, Velopack ou portátil), a edição e a build do Windows.
2. Abra **Contas** e use **Atualizar lista**. Copie as mensagens completas de condições administrativas, inclusive os códigos, e anote se o botão **Revisar criação da conta** está disponível. Em **Segurança → Sinais de gerenciamento e origem das políticas**, anote o estado e o código de domínio, Entra ID e MDM. O estado **User** de Entra indica um vínculo corporativo ou escolar da sessão. Uma conta Microsoft pessoal pode estar vinculada a uma conta local com SID próprio no Windows.
3. Se aparecer **Verificar contas sob UAC**, faça uma tentativa com a mesma conta administrativa usada no logon. Registre se o UAC abriu, foi cancelado ou aprovado e copie o resultado. A verificação consulta o Windows sem gravar contas ou políticas. Uma conta padrão deve sair da sessão e entrar com uma conta administrativa local autorizada.
4. Salve [diagnose-desktop-accounts.ps1](../scripts/diagnose-desktop-accounts.ps1) e execute o comando abaixo em um PowerShell de 64 bits na sessão original. Se autorizado, repita em uma janela aberta com **Executar como administrador** na mesma conta. Envie as duas saídas JSON junto com os textos coletados na interface. O script resume o tipo de token, a inscrição e os vínculos detectados, a enumeração de contas e grupos pelo Windows, o executável instalado e seu registro de integridade.

   ```powershell
   .\diagnose-desktop-accounts.ps1
   ```

5. Se o diagnóstico apontar instalação não confiável, confira se o atalho aberto é o da instalação Inno em Program Files. Use o código da interface e os campos de registro e SHA-256 do JSON para distinguir executável ausente, metadados ausentes e integridade divergente. Se o Windows apontar gerenciamento institucional ou recusar a elevação, envie o resultado ao administrador responsável.
6. Se a operação chegar ao Windows e falhar, envie o código nativo, o tipo de operação e o comprimento da senha utilizada. Registre se o Windows indica conta local, conta Microsoft pessoal ou conta corporativa/escolar em **Configurações → Contas**. Use somente os rótulos de tipo. Preserve senhas, PIN, endereços de e-mail, nomes de contas, SIDs, tenant e identificadores da máquina fora do relato.

O JSON conserva o HRESULT nativo de Entra em `management.entra.hresult`. Os resultados `0x00000000` e `0x00000001` com ausência de dados de vínculo indicam que a consulta não encontrou vínculo. Os contadores dos grupos mostram o total de membros e quantos correspondem a contas do inventário local por SID, sem expor os SIDs.

## Casos para homologação

Use contas de teste em uma estação autorizada. Faça a coleta somente leitura antes dos casos de alteração.

| Caso | Resultado esperado |
| --- | --- |
| Criar aluno com senha de 4, 5 ou 6 caracteres | O WinLab aceita a senha com confirmação idêntica. O Windows decide conforme a política efetiva. Se criar, a conta aparece na lista e é selecionada como alvo. |
| Confirmar com 0 a 3 caracteres ou valores divergentes | O WinLab impede a criação antes da chamada nativa. |
| Windows recusa a senha | O resultado inclui o código nativo. Os campos são limpos. Uma nova tentativa exige informar a senha e a confirmação novamente. |
| Superadmin | A prévia exige uma conta administrativa independente e habilitada de recuperação. Senha administrativa curta exibe aviso. |
| Recuperação | O Windows verifica o logon local com a credencial atual. O mínimo de quatro vale para criação. A conta de recuperação permanece protegida. |
| Cancelar UAC e tentar novamente | A criação fica pendente, os campos são limpos e o operador pode reintroduzir a senha e confirmar. |
| Trocar o alvo durante uma consulta | Respostas da conta anterior ficam fora dos indicadores e da prévia atual. |
| Aplicar e restaurar permissão | Em estação de teste autorizada, confirme o SID do aluno, a prévia, a observação pós-aplicação e a restauração do baseline pelo histórico. |
| Atualizar diagnóstico e contas | A interface mostra as condições atuais. Resultado inconclusivo continua bloqueando a alteração. |
