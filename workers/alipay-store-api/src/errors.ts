/** 统一 API 错误类型：status 为 HTTP 状态码，code 为稳定错误码，message 面向用户 */
export class ApiError extends Error {
  status: number;
  code: string;
  /** 可选附加响应头（例如 429 限流时的 Retry-After） */
  headers?: Record<string, string>;
  /** 可选附加 JSON 响应字段（例如 409 价格防跳变时附带最新试算价与超限原因） */
  data?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    headers?: Record<string, string>,
    data?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (headers && Object.keys(headers).length > 0) {
      this.headers = headers;
    }
    if (data && Object.keys(data).length > 0) {
      this.data = data;
    }
  }
}
