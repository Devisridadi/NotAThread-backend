# Creates an admin account in the live Supabase database, from your own computer.
# Run in backend/:  powershell -ExecutionPolicy Bypass -File scripts/supabase-admin-create.ps1
# It asks for the nat_app database password, then for the new admin's email, name and password.
# Nothing is saved to disk.
$ref  = 'zilkmcqldatqrgxybkjk'
$host_ = 'aws-1-ap-southeast-2.pooler.supabase.com'
$s = Read-Host 'Password of the nat_app database role' -AsSecureString
$p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
$app = [Uri]::EscapeDataString($p)
$env:NODE_ENV = 'development'
$env:DATABASE_URL = "postgresql://nat_app.${ref}:$app@${host_}:5432/postgres"
npm run admin:create
Remove-Item Env:DATABASE_URL
