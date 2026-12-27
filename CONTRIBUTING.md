# Contributing to EH Index MCP

Issues and pull requests are welcome in English or Chinese. 欢迎用中文或英文反馈问题、改进文档和提交代码。

## Report a problem or suggest an improvement

Search [existing issues](https://github.com/RichardGuan1/eh-index-mcp/issues) first. For a bug, include the server version or commit, client, Node.js version, operating system, and the smallest example that reproduces it. For a feature, describe what you want to do and where the current tools fall short.

Use invented titles and synthetic inputs. Leave out cookies, private links, account data, local paths and raw logs. Follow the [security policy](SECURITY.md) for sensitive reports.

## Work locally

Use Node.js 20.19.0 or later. From the repository root, run these commands.

```bash
npm ci
npm run check
npm run pack:smoke
```

- `npm run check` builds the server and runs the tests. For a bug fix, add a regression test using a small synthetic fixture in `tests/`.
- `npm run pack:smoke` installs a temporary package and checks the stdio interface and HTML parser. Dependency installation can contact npm. Neither check needs an account or live gallery data.
- `npm run smoke` is optional. It contacts the live site using the built server.

## Submit a change

Keep the server read-only. Preserve tool names, input and output schemas, and structured error codes. Explain any compatibility concerns in the pull request. Keep stdout reserved for MCP messages.

Use a short, descriptive commit title such as `docs: clarify the first connection check`. For user-facing changes, update both [English](README.md) and [Chinese](README.zh-CN.md) instructions. In the pull request, explain the change, list the checks you ran and mention any gaps.
