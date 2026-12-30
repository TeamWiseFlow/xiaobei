param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = 'Stop'

try {
    $current = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $allowed = @($current, 'S-1-5-18', 'S-1-5-32-544')
    foreach ($target in @([IO.Path]::GetDirectoryName($Path), $Path)) {
        $item = Get-Item -LiteralPath $target -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
        $acl = Get-Acl -LiteralPath $target
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
        $raw = New-Object Security.AccessControl.RawSecurityDescriptor(
            $acl.GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access))
        # A null DACL grants everyone access; an empty rules list cannot prove privacy.
        if ($null -eq $raw.DiscretionaryAcl -or $raw.DiscretionaryAcl.Count -eq 0) { exit 1 }
        foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) { continue }
            if ($rule.IdentityReference.Value -in $allowed) { continue }
            # CREATOR OWNER is a placeholder for the owner of an inherited child.
            if ($rule.IdentityReference.Value -eq 'S-1-3-0' -and
                ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)) { continue }
            exit 1
        }
    }
    exit 0
} catch {
    exit 1
}
