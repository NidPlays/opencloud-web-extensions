# web-app-unzip

This application provides a way to extract various archive formats on the client side, including:
- ZIP archives (.zip)
- TAR archives (.tar)
- Gzip compressed TAR archives (.tar.gz, .tgz)
- Bzip2 compressed TAR archives (.tar.bz2, .tbz2)

The extraction utilizes web workers for all archive formats to ensure the web UI stays responsive during the process, even when extracting large files.

## Configuration

The maximum archive size can be configured via the application configuration. By default, the maximum size is set to 1GB (1024MB).

```json
{
  "maxSizeMB": 2048
}
```

### Configuration Options

- `maxSizeMB` (optional, number): Maximum archive size in megabytes. Default: 1024 (1GB)

Example configuration for 2GB limit:
```json
{
  "external_apps": [
    {
      "id": "unzip",
      "path": "web-app-unzip",
      "config": {
        "maxSizeMB": 2048
      }
    }
  ]
}
```
