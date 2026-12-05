import { apiClient } from "../../../lib/axios";
import type { ApiResponseEnvelope } from "../../../lib/api/apiError";

export interface CustomerItem {
  customerId: number;
  customerCode: string;
  companyName: string;
  contactPerson?: string | null;
  email?: string | null;
  country?: string | null;
  totalOrdersCount: number;
  createdAt: string;
  updatedAt?: string | null;
}

export interface PagedCustomerResult {
  items: CustomerItem[];
  totalCount: number;
  pageNumber: number;
  pageSize: number;
}

export interface CreateCustomerPayload {
  customerCode?: string | null;
  companyName: string;
  contactPerson?: string | null;
  email?: string | null;
  country?: string | null;
}

export interface UpdateCustomerPayload {
  companyName: string;
  contactPerson?: string | null;
  email?: string | null;
  country?: string | null;
}

export const customerApi = {
  async list(params: { search?: string; page?: number; pageSize?: number }) {
    const res = await apiClient.get<ApiResponseEnvelope<PagedCustomerResult>>(
      "/customers",
      {
        params: {
          search: params.search || undefined,
          page: params.page ?? 1,
          pageSize: params.pageSize ?? 20,
        },
      },
    );
    return res.data.data;
  },

  async create(payload: CreateCustomerPayload) {
    const res = await apiClient.post<ApiResponseEnvelope<CustomerItem>>(
      "/customers",
      payload,
    );
    return res.data;
  },

  async update(id: number, payload: UpdateCustomerPayload) {
    const res = await apiClient.put<ApiResponseEnvelope<CustomerItem>>(
      `/customers/${id}`,
      payload,
    );
    return res.data;
  },

  async remove(id: number) {
    const res = await apiClient.delete<ApiResponseEnvelope<{ customerId: number }>>(
      `/customers/${id}`,
    );
    return res.data;
  },
};
