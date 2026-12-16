/** 统一 API 错误类型：status 为 HTTP 状态码，code 为稳定错误码，message 面向用户 */
export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}
