// JSON lines over stdin/stdout. Each decision scores one token per available action.
#include "llama.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cmath>
#include <iostream>
#include <stdexcept>
#include <vector>
using json = nlohmann::json;
using tokens = std::vector<llama_token>;

int main(int argc, char **argv) try {
    if (argc != 2) throw std::runtime_error("Expected a GGUF path");
    llama_backend_init();
    auto mp = llama_model_default_params();
    mp.n_gpu_layers = 0;
    auto *model = llama_model_load_from_file(argv[1], mp);
    if (!model) throw std::runtime_error("GGUF load failed");
    auto cp = llama_context_default_params();
    cp.n_ctx = 2048;
    cp.n_batch = 2048;
    cp.n_ubatch = 128;
    cp.n_threads = cp.n_threads_batch = 4;
    auto *ctx = llama_init_from_model(model, cp);
    if (!ctx) throw std::runtime_error("Context creation failed");
    const auto *vocab = llama_model_get_vocab(model);
    auto encode = [&](const std::string &s) {
        tokens ids(2048);
        int n = llama_tokenize(vocab, s.data(), s.size(), ids.data(), ids.size(), false, true);
        if (n <= 0) throw std::runtime_error("Bad or oversized prompt");
        ids.resize(n);
        return ids;
    };
    char desc[256] = {};
    llama_model_meta_val_str(model, "general.name", desc, sizeof(desc));
    auto *batch = llama_batch_ext_init(ctx);
    std::cout << json{{"model", desc}} << std::endl;
    tokens previous;
    for (std::string line; std::getline(std::cin, line);) {
        auto req = json::parse(line);
        auto ids = encode(req.at("prompt"));
        int count = req.at("count");
        if (count < 2 || count > 26) throw std::runtime_error("Invalid option count");
        auto memory = llama_get_memory(ctx);
        size_t start = 0;
        if (!req.at("reset").get<bool>()) {
            while (start < previous.size() && start + 1 < ids.size() && previous[start] == ids[start]) ++start;
        }
        if (!start || !llama_memory_seq_rm(memory, 0, start, -1)) {
            llama_memory_clear(memory, true);
            start = 0;
        }
        llama_batch_ext_clear(batch);
        for (size_t i = start; i < ids.size(); ++i) {
            const int index = llama_batch_ext_add_token(batch, 0, ids[i]);
            const llama_pos position = i;
            llama_batch_ext_set_pos(batch, index, &position);
        }
        llama_batch_ext_set_output_logits(batch, ids.size() - start - 1, true);
        if (llama_process(ctx, LLAMA_PROCESS_TYPE_DECODE, batch)) throw std::runtime_error("Inference failed");
        const auto *logits = llama_get_logits_ith(ctx, -1);
        if (!logits) throw std::runtime_error("Missing model scores");
        std::vector<float> scores;
        for (int i = 0; i < count; ++i) {
            auto id = encode(std::string(1, 'A' + i));
            if (id.size() != 1 || !std::isfinite(logits[id[0]])) throw std::runtime_error("Invalid action token");
            scores.push_back(logits[id[0]]);
        }
        int best = std::max_element(logits, logits + llama_vocab_n_tokens(vocab)) - logits;
        std::cout << json{{"logits", scores}, {"tokens", ids.size()}, {"rawTop", best},
                          {"inMenu", std::any_of(scores.begin(), scores.end(), [&](float v){return v == logits[best];})}} << std::endl;
        previous = std::move(ids);
    }
    llama_batch_ext_free(batch);
    llama_free(ctx);
    llama_model_free(model);
    llama_backend_free();
    return 0;
} catch (const std::exception &e) {
    std::cerr << e.what() << std::endl;
    return 1;
}
