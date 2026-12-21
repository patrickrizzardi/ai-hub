FROM oven/bun:1.4.4

WORKDIR /app
COPY hub-share/ /app/

USER 65532:65532
ENV PORT=3400
EXPOSE 3400
CMD ["bun", "main.ts"]
