# GPU routes for W Agent v4
1. **Hosted GPU (default)**: abliterated APIs run on provider GPUs — Inferway,
   UncensoredLabs, Abliterator, NEAR AI TEE, Featherless, Venice etc. (Catalog tab, GPU badge).
2. **Self-host GPU**: set `OLLAMA_BASE_URL=http://<gpu-box>:11434/v1` (model dolphin3 or
   abliterated GGUF) or `VLLM_BASE_URL` + `VLLM_MODEL`. Docker: `docker compose --profile gpu up`
   (NVIDIA toolkit), then `ollama pull dolphin3`.
3. **Free GPU sessions**: HF Spaces ZeroGPU (88 uncensored Spaces in awesome list, shared quota,
   Gradio not OpenAI API), Kaggle ~30 GPU-h/week, Colab free T4 (session/idle limits, no
   guaranteed uptime — do not build production on it), Modal starter credits (check card terms).
   Serve via vLLM/Ollama + tunnel only for your own account; respect platform ToS.
4. **Image/video**: Pollinations image built-in; Venice/NanoGPT image+video APIs via catalog keys;
   self-host ComfyUI on GPU box as generic REST connector.
Render free has NO GPU and 512MB RAM — GPU brain is always remote/self-hosted.
