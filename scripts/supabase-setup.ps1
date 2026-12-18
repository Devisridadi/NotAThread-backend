# Creates the tables in Supabase, from your own computer. Run in backend/:  powershell -File scripts/supabase-setup.ps1
# It asks for the two passwords here; nothing is saved to disk.
$ref  = 'zilkmcqldatqrgxybkjk'
$host_ = 'aws-1-ap-southeast-2.pooler.supabase.com'
function Ask($label) {
  $s = Read-Host $label -AsSecureString
  $p = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))
  [Uri]::EscapeDataString($p)
}
$owner = Ask 'Password of the postgres owner role'
$app   = Ask 'Password of the nat_app role'
$env:NODE_ENV = 'development'
$env:DATABASE_MIGRATION_URL = "postgresql://postgres.${ref}:$owner@${host_}:5432/postgres"
$env:DATABASE_URL = "postgresql://nat_app.${ref}:$app@${host_}:5432/postgres"
npm run db:migrate
