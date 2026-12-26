# backend/Dockerfile — 面向阿里云 2核2G 服务器优化的 FastAPI + PDFMathTranslate 后端镜像
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HF_ENDPOINT=https://hf-mirror.com \
    LOCAL_SINGLE_USER=0 \
    BACKEND_HOST=0.0.0.0 \
    BACKEND_PORT=8765

# 安装 PyMuPDF / OpenCV / pdf2zh 所需的精简系统库与中文字体（思源黑体）
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    fonts-noto-cjk \
    curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt /app/requirements.txt
RUN pip install --upgrade pip && pip install -r /app/requirements.txt

COPY backend/ /app/

# 确保数据与缓存持久化目录存在（由 docker-compose volume 挂载）
RUN mkdir -p /app/data/outputs /app/data/uploads

EXPOSE 8765

# 单 worker 启动以最大化节省 2G 内存；PDF 翻译由内置受控并发队列（MAX_TRANSLATE_WORKERS=1）顺序调度
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8765", "--workers", "1", "--proxy-headers"]
