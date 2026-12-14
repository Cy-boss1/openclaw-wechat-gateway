FROM node:24-slim
WORKDIR /app
RUN npm install --no-bin-links --unsafe-perm openclaw@2026.12.11 @tencent-weixin/openclaw-weixin@2.4.10 \
 && npm cache clean --force
COPY bridge-plugin ./bridge-plugin
COPY proxy.js disabled-plugins.json entrypoint.sh ./
RUN chmod +x entrypoint.sh && mkdir -p /data
CMD ["/app/entrypoint.sh"]
