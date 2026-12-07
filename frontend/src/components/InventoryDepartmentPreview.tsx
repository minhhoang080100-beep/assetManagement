import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { inventoryReport } from '../lib/inventoryReport';
import type { InventoryAudit } from '../lib/types';

interface DepartmentPreview {
  department: string;
  assetCount: number;
  products: { name: string; specs?: string; ledgerReference?: string; quantity: number }[];
}

function reportPreview(report: InventoryAudit): DepartmentPreview {
  return {
    department: report.department ?? '',
    assetCount: report.items.length,
    products: inventoryReport(report).rows.flatMap(row => row.catalogQuantity === undefined ? [] : [{
      name: row.name, specs: row.specs, quantity: row.catalogQuantity, ledgerReference: row.ledger,
    }]),
  };
}

export default function InventoryDepartmentPreview({ department, report }: { department: string; report?: InventoryAudit }) {
  const catalog = useQuery({
    queryKey: ['equipments', 'inventory-product-preview', department],
    queryFn: () => api.get<DepartmentPreview>('/api/inventory/product-preview?department=' + encodeURIComponent(department)),
    enabled: !report,
  });
  if (!report && catalog.isError) {
    return <div className="flex flex-wrap items-center gap-2 text-sm">
      <p role="alert">Không tải được danh mục của {department}.</p>
      <button type="button" disabled={catalog.isFetching} onClick={() => void catalog.refetch()}
        className="min-h-11 rounded-md border px-3 font-medium focus-visible:outline-2 disabled:opacity-60">Thử lại</button>
    </div>;
  }
  const preview = report ? reportPreview(report) : catalog.data;
  if (!preview) return <p role="status" className="text-sm text-muted-foreground">Đang tải danh mục của {department}…</p>;
  const { products, assetCount } = preview;
  const source = report ? 'Danh mục trong biên bản' : 'Danh mục hiện tại của đơn vị';
  return <section aria-label={source} className="min-w-0 rounded-md border px-3 py-2 text-sm">
    <p className="font-medium">{source}</p>
    <p role="status" className="mt-1 tabular-nums">{products.length} dòng sản phẩm · {assetCount} mã tài sản</p>
    {products.length > 0 ? <details>
      <summary className="min-h-11 w-fit cursor-pointer rounded py-3 font-medium text-emerald-800 underline underline-offset-4 focus-visible:outline-2">
        Xem danh sách sản phẩm
      </summary>
      <div className="max-h-72 overflow-y-auto">
        <table className="w-full text-left">
          <caption className="sr-only">Số lượng trong danh mục của {department}</caption>
          <thead className="sticky top-0 bg-background"><tr>
            <th scope="col" className="p-2">Sản phẩm</th>
            <th scope="col" className="p-2 text-right">Số lượng</th>
          </tr></thead>
          <tbody>{products.map((product, index) => <tr key={index} className="border-t">
            <th scope="row" className="break-words p-2 font-normal">{product.name}
              {product.specs && <span className="block text-muted-foreground">{product.specs}</span>}
              {product.ledgerReference && <span className="block text-muted-foreground">Dòng sổ {product.ledgerReference}</span>}
            </th>
            <td className="p-2 text-right align-top tabular-nums">{product.quantity}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details> : <p className="mt-1 text-muted-foreground">{report ? 'Biên bản này chưa có mã tài sản.' : 'Đơn vị chưa có tài sản đang hoạt động.'}</p>}
  </section>;
}
