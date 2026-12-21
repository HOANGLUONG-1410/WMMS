import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { catalogApi } from "../api/catalogApi";
import type {
  VisualCatalogProductDto,
  RoutingStageDto,
  MaterialCatalogDto,
  SupplierDto,
  CreateSupplierDto,
  UpdateSupplierDto,
  SupplierFilterParams,
  PagedSupplierResult,
} from "../types";

/**
 * Hook truy vấn danh mục sản phẩm hoàn thiện từ Backend
 */
export function useVisualProducts(category?: string, enabled = true) {
  return useQuery<VisualCatalogProductDto[]>({
    queryKey: ["catalog", "products", category],
    queryFn: () => catalogApi.getVisualProducts(category),
    enabled,
    staleTime: 1000 * 60 * 5, // 5 phút cache
  });
}

/**
 * Hook truy vấn quy trình sản xuất mẫu (Default Routing Stages) của một sản phẩm
 */
export function useDefaultRouting(productId: number | null) {
  return useQuery<RoutingStageDto[]>({
    queryKey: ["catalog", "routing", productId],
    queryFn: () => (productId ? catalogApi.getDefaultRouting(productId) : Promise.resolve([])),
    enabled: !!productId,
    staleTime: 1000 * 60 * 10,
  });
}

/**
 * Hook truy vấn danh mục nguyên vật liệu chuẩn xưởng
 */
export function useMaterials(group?: string) {
  return useQuery<MaterialCatalogDto[]>({
    queryKey: ["catalog", "materials", group],
    queryFn: () => catalogApi.getMaterials(group),
    staleTime: 1000 * 60 * 5,
  });
}

/**
 * Hook truy vấn danh sách nhà cung cấp từ Database
 */
export function useSuppliers(params: SupplierFilterParams = {}, enabled = true) {
  return useQuery<PagedSupplierResult>({
    queryKey: ["catalog", "suppliers", params],
    queryFn: () => catalogApi.getSuppliers(params),
    enabled,
    staleTime: 1000 * 60 * 2,
  });
}

/**
 * Hook truy vấn chi tiết 1 nhà cung cấp từ Database
 */
export function useSupplierDetail(supplierId: number | null, enabled = true) {
  return useQuery<SupplierDto>({
    queryKey: ["catalog", "supplier-detail", supplierId],
    queryFn: () => catalogApi.getSupplierById(supplierId as number),
    enabled: enabled && Boolean(supplierId && supplierId > 0),
  });
}

/**
 * Hook tạo mới nhà cung cấp
 */
export function useCreateSupplier() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateSupplierDto) => catalogApi.createSupplier(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["catalog", "suppliers"] });
      queryClient.invalidateQueries({ queryKey: ["purchasing"] });
    },
  });
}

/**
 * Hook cập nhật thông tin nhà cung cấp
 */
export function useUpdateSupplier() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      supplierId,
      payload,
    }: {
      supplierId: number;
      payload: UpdateSupplierDto;
    }) => catalogApi.updateSupplier(supplierId, payload),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ["catalog", "suppliers"] });
      queryClient.invalidateQueries({
        queryKey: ["catalog", "supplier-detail", variables.supplierId],
      });
      queryClient.invalidateQueries({ queryKey: ["purchasing"] });
    },
  });
}

