export interface Pagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface SuccessEnvelope<T> {
  data: T;
  meta: { requestId: string; pagination?: Pagination };
}
