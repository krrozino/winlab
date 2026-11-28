using System;

namespace WinLab.Contracts.Administration;

public static class AccountCredential
{
    public const int MinimumLength = 4;
    public const int MaximumLength = 127;
    public static string CreateError =>
        $"Use uma senha de {MinimumLength} a {MaximumLength} caracteres, sem caractere nulo.";
    public const string RecoveryError = "Informe a senha atual da conta local, sem caractere nulo.";

    public static bool IsValidForCreation(string? password) =>
        IsValidForRecovery(password) && password!.Length >= MinimumLength;

    public static bool IsValidForRecovery(string? password) =>
        password is { Length: > 0 and <= MaximumLength } && !password.Contains('\0');
}

public sealed class AccountNativeException(string action, int code) : InvalidOperationException(Describe(action, code))
{
    public string ErrorCode => code is 1325 or 2244 or 2245 or 2246 ? "WINDOWS_PASSWORD_POLICY" : "WINDOWS_ACCOUNT_ERROR";

    private static string Describe(string action, int code)
    {
        string detail = code switch
        {
            5 => "Confirme a autorização administrativa no Windows.",
            86 or 1326 => "Confira a senha atual e confirme se a conta permite logon com uma credencial local.",
            1325 or 2244 or 2245 or 2246 => "Escolha uma senha que atenda à política de comprimento, complexidade, idade e histórico do Windows.",
            1327 or 1385 => "A política do Windows restringe o logon interativo desta conta. Consulte o administrador.",
            1331 => "A conta está desativada.",
            1909 => "A conta está bloqueada. Consulte o administrador.",
            2224 => "O nome já pertence a uma conta local. Escolha outro nome.",
            _ => "Consulte o administrador do Windows com este código."
        };
        return $"O Windows recusou a operação de {action} (código {code}). {detail}";
    }
}
