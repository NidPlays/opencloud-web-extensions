# web-app-unzip

This application provides a way to extract various archive formats on the client side, including:

- ZIP archives (.zip)
- TAR archives (.tar)
- Gzip compressed TAR archives (.tar.gz, .tgz)
- Bzip2 compressed TAR archives (.tar.bz2, .tbz2) - planned support

The extraction utilizes web workers (for ZIP files) to ensure the web UI stays responsive during the process.

## Configuration

In `apps.yaml` you can override configuration like this:

```yaml
unzip:
  config:
    maxArchiveSize: 1000000000
```

`maxArchiveSize` sets the maximum size of an archive that can be extracted, in bytes. Archives above that size show a disabled action with a tooltip stating the limit. Defaults to `1024000000` (1 GB).

Keep in mind that extraction happens in the browser, so the whole archive and its extracted contents have to fit into the memory of the client machine.
