#!/bin/sh
# Builds with a profile of the engine at work, so that the compiler favors what a search really does.
# Usage: pgo.sh <cargo build arguments>, for example: pgo.sh -p scheduler-cli
# RUSTFLAGS reach both builds. The profile tool comes with `rustup component add llvm-tools`; LLVM_PROFDATA names another,
# which must be of the compiler's own LLVM version.
set -eu
cd "$(dirname "$0")"

host=$(rustc -vV | sed -n 's/^host: //p')
tool=${LLVM_PROFDATA:-$(rustc --print sysroot)/lib/rustlib/$host/bin/llvm-profdata}
if [ ! -x "$tool" ]; then
  echo "There is no profile tool at $tool: rustup component add llvm-tools" >&2
  exit 1
fi
flags=${RUSTFLAGS:-}
work=$PWD/target/pgo
rm -rf "$PWD/target/pgo/raw"

# With --target the flags stay out of build scripts, which would leave profiles of their own.
RUSTFLAGS="$flags -C profile-generate=$work/raw" \
  cargo build --release --locked --target "$host" --target-dir "$work/build" -p scheduler-cli
# Threads of one process would lose each other's counts, so each group of days gets a process with one thread.
jobs=
for days in tiny- t3-w t5- t10- t20-; do
  "$work/build/$host/release/scheduler-cli" train yardstick "$days" &
  jobs="$jobs $!"
done
for job in $jobs; do
  wait "$job"
done
"$tool" merge -o "$work/profile.profdata" "$work/raw"

RUSTFLAGS="$flags -C profile-use=$work/profile.profdata" cargo build --release --locked --target "$host" "$@"
echo "Built in $PWD/target/$host/release"
