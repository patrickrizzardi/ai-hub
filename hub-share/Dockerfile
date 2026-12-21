FROM oven/bun:1.4.4

WORKDIR /app
COPY hub-share/ /app/

# The share_data volume takes its owner from the image of whichever container mounts it first. The
# hub's image makes /share-data owned by uid 1000 (its bun user, which writes the snapshots), so this
# one makes the same folder with the same owner: either start order gives the volume to uid 1000.
# The files the hub writes are mode 644, so this user (65532) reads them without owning anything.
# share_inbox is the other way round: this user writes, so both images give /share-inbox to 65532, and
# the hub, which mounts it read-only, reads the files and folders (mode 644 and 755) as a stranger.
RUN mkdir /share-data /share-inbox && chown 1000:1000 /share-data && chown 65532:65532 /share-inbox

USER 65532:65532
ENV PORT=3400
EXPOSE 3400
CMD ["bun", "main.ts"]
