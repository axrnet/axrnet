# @axrnet/storage

Storage contracts and adapters for AXRNET.

- `MemoryStorageDriver`: in-process development/test storage.
- `FileSystemStorageDriver`: durable local files via an injected `FileSystemStorageIO` facade; checks lexical and real-path containment and rejects symbolic-link segments (including dangling links). The injected facade must provide `lstat()` as well as `realpath()`.
- `S3StorageDriver`: facade for an injected S3-compatible client (`putObject`, `getObject`, `headObject`, `deleteObject`).

The `FileSystemStorageIO` contract requires `lstat()` in addition to `realpath()`; when adapting Node's `node:fs/promises`, pass `lstat: fs.lstat`. This detects dangling symbolic links before reads and writes. Consumers implementing a custom filesystem facade must add this method when upgrading.

The S3 adapter does not import AWS SDK or generate signed URLs. Wrap AWS SDK v3, MinIO or a compatible client and provide a public base URL when required.

Keep the filesystem storage root outside public write access and do not allow untrusted local users to mutate it. The adapter checks symlinks before filesystem operations, but the injected filesystem interface does not provide directory-handle-based race-free writes; OS permissions must prevent a hostile local process from concurrently replacing storage directories or files. Real S3 integration, multipart operations, signed URLs and malware scanning remain future work.
