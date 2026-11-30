#!/bin/sh
# Read-only package/executable inspection; never install, remove or invoke gs.
set -eu
if command -v gs >/dev/null 2>&1; then
  printf '%s\n' 'Ghostscript absence check failed: executable present.' >&2
  exit 1
fi
format=deb
if command -v dpkg-query >/dev/null 2>&1; then
  packages="$(dpkg-query -W -f='${binary:Package} ${db:Status-Status}\n' 2>/dev/null)" || format=unavailable
elif command -v apk >/dev/null 2>&1; then
  format=apk
  packages="$(apk info 2>/dev/null)" || format=unavailable
else
  format=unavailable
fi
if [ "$format" = unavailable ]; then
  printf '%s\n' 'Ghostscript absence check failed: package inventory unavailable.' >&2
  exit 1
fi
# libgsf, libgssapi, libgsasl and libgstreamer are unrelated libraries.
# Debian interpreter libraries use libgs, libgs-... or libgs<version> names.
if ! {
  printf '%s\n' "$packages" | awk -v format="$format" '
  format == "apk" {
    if (NF != 1 || $1 !~ /^[A-Za-z0-9][A-Za-z0-9._+-]*$/) invalid=1
    if (tolower($1) ~ /^(ghostscript($|[-_])|libgs($|[0-9_-]))/) found=1
    rows++
    next
  }
  NF != 2 { invalid=1; next }
  $1 !~ /^[a-z0-9][a-z0-9+.-]*(:[a-z0-9][a-z0-9-]*)?$/ { invalid=1 }
  $2 !~ /^(not-installed|config-files|half-installed|unpacked|half-configured|triggers-awaited|triggers-pending|installed)$/ { invalid=1 }
  { rows++ }
  $2 != "not-installed" && $2 != "config-files" && $1 ~ /^(ghostscript($|[-:])|libgs($|[0-9:-]))/ { found=1 }
  END { exit (invalid || found || rows == 0) }
'
} 2>/dev/null; then
  printf '%s\n' 'Ghostscript absence check failed: interpreter package present or invalid inventory.' >&2
  exit 1
fi
printf '%s\n' '{"event":"ghostscript-absence","executable":"absent","installedPackages":"absent"}'
