#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
root="${LLAMA_CPP_DIR:-$HOME/llama.cpp}"
lib="$root/build/bin"
mkdir -p .local-model
"${CXX:-c++}" -std=c++17 -O2 -I"$root/include" -I"$root/ggml/include" -I"$root/vendor" \
  clients/gguf.cpp -L"$lib" -Wl,-rpath,"$lib" -lllama -lggml -lggml-base -o .local-model/guard-gguf
