"""把后端错误码导出为前端常量：`uv run python -m app.scripts.export_error_codes`。

输出到 packages/api-client/src/error-codes.ts。tests/test_error_codes.py 会检查该文件与枚举一致。
"""

from pathlib import Path

from app.core.error_codes import ErrorCode

OUTPUT = Path(__file__).resolve().parents[4] / "packages" / "api-client" / "src" / "error-codes.ts"


def render_typescript() -> str:
    lines = [
        "// 由 apps/server/app/core/error_codes.py 生成，不要手动修改。",
        "// 重新生成：cd apps/server && uv run python -m app.scripts.export_error_codes",
        "// 错误码的含义与维护规则见 docs/engineering/接口规范.md 第 5 节。",
        "export const ErrorCode = {",
    ]
    for code in ErrorCode:
        lines.append(f"  /** {code.default_msg} */")
        lines.append(f"  {code.name}: {int(code)},")
    lines += [
        "} as const;",
        "",
        "export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];",
        "",
    ]
    return "\n".join(lines)


def main() -> None:
    OUTPUT.write_bytes(render_typescript().encode("utf-8"))
    print(f"wrote {OUTPUT}")


if __name__ == "__main__":
    main()
