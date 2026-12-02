import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { apiFetch, formatKes } from '../lib/api.ts';
import type { BomHeaderRecord, ProductRecord, TimberDimension, TimberSpecies } from '../types/erp.ts';

interface BomCompDraft {
  componentType: 'TIMBER' | 'ACCESSORY';
  speciesId: string;
  dimensionId: string;
  cutLengthFt: string;
  piecesPerUnit: string;
  materialName: string;
  unitLabel: string;
  quantityPerUnit: string;
  estimatedUnitCostKes: string;
}

export function ProductsAndBomView({ mode, canManage }: { mode: 'products' | 'bom'; canManage: boolean }) {
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [boms, setBoms] = useState<BomHeaderRecord[]>([]);
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Product form
  const [editingProdId, setEditingProdId] = useState<number | null>(null);
  const [prodForm, setProdForm] = useState({
    productCode: '',
    name: '',
    category: 'Doors',
    defaultSellingPriceKes: '6800',
    description: '',
    productionInstructions: '',
  });

  // BOM form
  const [bomProductId, setBomProductId] = useState('');
  const [bomName, setBomName] = useState('');
  const [labourCost, setLabourCost] = useState('950');
  const [overheadCost, setOverheadCost] = useState('250');
  const [components, setComponents] = useState<BomCompDraft[]>([]);

  const load = async () => {
    try {
      const [prods, bomList, cat] = await Promise.all([
        apiFetch<ProductRecord[]>('/api/products'),
        apiFetch<BomHeaderRecord[]>('/api/boms'),
        apiFetch<{ species: TimberSpecies[]; dimensions: TimberDimension[] }>('/api/catalogue'),
      ]);
      setProducts(prods);
      setBoms(bomList);
      setSpecies(cat.species);
      setDimensions(cat.dimensions);
      if (!bomProductId && prods.length > 0) setBomProductId(String(prods[0].id));
      if (components.length === 0 && cat.species.length > 0 && cat.dimensions.length > 0) {
        setComponents([
          {
            componentType: 'TIMBER',
            speciesId: String(cat.species[0].id),
            dimensionId: String(cat.dimensions[0].id),
            cutLengthFt: '6',
            piecesPerUnit: '2',
            materialName: 'Vertical Stiles',
            unitLabel: 'pcs',
            quantityPerUnit: '2',
            estimatedUnitCostKes: '0',
          },
        ]);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [mode]);

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const payload = {
        ...prodForm,
        defaultSellingPriceKes: Number(prodForm.defaultSellingPriceKes),
      };
      if (editingProdId) {
        await apiFetch(`/api/products/${editingProdId}`, { method: 'PUT', body: JSON.stringify(payload) });
        setSuccess('Product updated.');
      } else {
        await apiFetch('/api/products', { method: 'POST', body: JSON.stringify(payload) });
        setSuccess('Manufactured product created.');
      }
      setEditingProdId(null);
      setProdForm({
        productCode: '',
        name: '',
        category: 'Doors',
        defaultSellingPriceKes: '6800',
        description: '',
        productionInstructions: '',
      });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSaveBom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/boms', {
        method: 'POST',
        body: JSON.stringify({
          productId: Number(bomProductId),
          name: bomName || 'Standard Production Recipe',
          standardLabourCostKes: Number(labourCost || 0),
          standardOverheadKes: Number(overheadCost || 0),
          components: components.map((c) =>
            c.componentType === 'TIMBER'
              ? {
                  componentType: 'TIMBER',
                  speciesId: Number(c.speciesId),
                  dimensionId: Number(c.dimensionId),
                  cutLengthFt: Number(c.cutLengthFt),
                  piecesPerUnit: Number(c.piecesPerUnit),
                  materialName: c.materialName,
                }
              : {
                  componentType: 'ACCESSORY',
                  materialName: c.materialName,
                  unitLabel: c.unitLabel,
                  quantityPerUnit: Number(c.quantityPerUnit),
                  estimatedUnitCostKes: Number(c.estimatedUnitCostKes),
                }
          ),
        }),
      });
      setBomName('');
      setSuccess('New BOM version saved (previous completed batches retain their historical BOM snapshots).');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (mode === 'products') {
    return (
      <div className="space-y-6">
        {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
        {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {canManage && (
            <form onSubmit={handleSaveProduct} className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editingProdId ? 'Edit Manufactured Product' : 'New Finished Product'}
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Product Code</label>
                  <input
                    required
                    value={prodForm.productCode}
                    onChange={(e) => setProdForm({ ...prodForm, productCode: e.target.value })}
                    placeholder="PRD-DOOR-01"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <input
                    required
                    value={prodForm.category}
                    onChange={(e) => setProdForm({ ...prodForm, category: e.target.value })}
                    placeholder="Doors / Frames / Furniture"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Product Name</label>
                <input
                  required
                  value={prodForm.name}
                  onChange={(e) => setProdForm({ ...prodForm, name: e.target.value })}
                  placeholder="Standard Cypress Panel Door"
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Default Selling Price (KES)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={prodForm.defaultSellingPriceKes}
                  onChange={(e) => setProdForm({ ...prodForm, defaultSellingPriceKes: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  value={prodForm.description}
                  onChange={(e) => setProdForm({ ...prodForm, description: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Production Instructions</label>
                <textarea
                  rows={2}
                  value={prodForm.productionInstructions}
                  onChange={(e) => setProdForm({ ...prodForm, productionInstructions: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex gap-2">
                <button type="submit" className="flex-1 py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
                  {editingProdId ? 'Update Product' : 'Create Product'}
                </button>
                {editingProdId && (
                  <button
                    type="button"
                    onClick={() => setEditingProdId(null)}
                    className="px-3 py-2 text-sm border border-slate-300 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}

          <div className={`${canManage ? 'xl:col-span-8' : 'xl:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
            <h3 className="font-display text-base font-semibold text-slate-900 mb-3">Manufactured Products Catalogue</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-2 font-medium">Code</th>
                    <th className="py-2 font-medium">Product</th>
                    <th className="py-2 font-medium">Category</th>
                    <th className="py-2 font-medium text-right">Default Price</th>
                    <th className="py-2 font-medium text-right">Active BOMs</th>
                    <th className="py-2 font-medium text-right">Finished Stock</th>
                    <th className="py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {products.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="py-2.5 font-mono text-slate-700">{p.product_code}</td>
                      <td className="py-2.5">
                        <div className="font-medium text-slate-900">{p.name}</div>
                        {p.production_instructions && (
                          <div className="text-slate-500">{p.production_instructions}</div>
                        )}
                      </td>
                      <td className="py-2.5 text-slate-600">{p.category}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatKes(p.default_selling_price_kes)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{p.active_bom_count}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium text-emerald-700">
                        {p.finished_stock_qty} units
                      </td>
                      <td className="py-2.5 text-right">
                        {canManage && (
                          <button
                            onClick={() => {
                              setEditingProdId(p.id);
                              setProdForm({
                                productCode: p.product_code,
                                name: p.name,
                                category: p.category,
                                defaultSellingPriceKes: String(p.default_selling_price_kes),
                                description: p.description,
                                productionInstructions: p.production_instructions,
                              });
                            }}
                            className="text-emerald-700 hover:underline font-medium cursor-pointer"
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {products.length === 0 && (
                <p className="text-sm text-slate-500 py-8 text-center">No finished products created yet.</p>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // BOM Management view
  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      {canManage && (
        <form onSubmit={handleSaveBom} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h3 className="font-display text-base font-semibold text-slate-900">
              Configure Bill of Materials &amp; Cut-List Recipe
            </h3>
            <p className="text-xs text-slate-500">
              Define exact timber cut lengths (e.g. 2 × 6 ft + 2 × 3 ft), accessories, and standard labour per unit.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Finished Product</label>
              <select
                required
                value={bomProductId}
                onChange={(e) => setBomProductId(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="">Select product...</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">BOM Recipe Name</label>
              <input
                required
                value={bomName}
                onChange={(e) => setBomName(e.target.value)}
                placeholder="e.g. Standard Door Cut-List v2"
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Standard Labour / Unit (KES)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={labourCost}
                onChange={(e) => setLabourCost(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Other Overhead / Unit (KES)</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={overheadCost}
                onChange={(e) => setOverheadCost(e.target.value)}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-700">Recipe Components (Per 1 Unit)</h4>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setComponents((prev) => [
                      ...prev,
                      {
                        componentType: 'TIMBER',
                        speciesId: String(species[0]?.id ?? ''),
                        dimensionId: String(dimensions[0]?.id ?? ''),
                        cutLengthFt: '6',
                        piecesPerUnit: '2',
                        materialName: 'Timber Cut',
                        unitLabel: 'pcs',
                        quantityPerUnit: '2',
                        estimatedUnitCostKes: '0',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-emerald-700 bg-emerald-50 rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Timber Cut</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setComponents((prev) => [
                      ...prev,
                      {
                        componentType: 'ACCESSORY',
                        speciesId: '',
                        dimensionId: '',
                        cutLengthFt: '0',
                        piecesPerUnit: '0',
                        materialName: 'Nails / Glue',
                        unitLabel: 'kg',
                        quantityPerUnit: '0.5',
                        estimatedUnitCostKes: '250',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Accessory / Hardware</span>
                </button>
              </div>
            </div>

            <div className="space-y-2">
              {components.map((c, idx) => (
                <div key={idx} className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end p-2.5 border border-slate-200 rounded-lg text-xs">
                  {c.componentType === 'TIMBER' ? (
                    <>
                      <div>
                        <label className="block text-slate-600 mb-1">Timber Species</label>
                        <select
                          value={c.speciesId}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, speciesId: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          {species.map((s) => (
                            <option key={s.id} value={s.id}>{s.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Dimension</label>
                        <select
                          value={c.dimensionId}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, dimensionId: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                        >
                          {dimensions.map((d) => (
                            <option key={d.id} value={d.id}>{d.label}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Cut Length (ft)</label>
                        <input
                          type="number"
                          step="0.5"
                          min="0.5"
                          value={c.cutLengthFt}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, cutLengthFt: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Pieces / Unit</label>
                        <input
                          type="number"
                          step="1"
                          min="1"
                          value={c.piecesPerUnit}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, piecesPerUnit: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Part Label</label>
                        <input
                          value={c.materialName}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, materialName: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="sm:col-span-2">
                        <label className="block text-slate-600 mb-1">Accessory / Consumable Name</label>
                        <input
                          value={c.materialName}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, materialName: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Unit</label>
                        <input
                          value={c.unitLabel}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, unitLabel: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Qty / Unit</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={c.quantityPerUnit}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, quantityPerUnit: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-slate-600 mb-1">Cost / Unit (KES)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={c.estimatedUnitCostKes}
                          onChange={(e) =>
                            setComponents((prev) => prev.map((x, i) => (i === idx ? { ...x, estimatedUnitCostKes: e.target.value } : x)))
                          }
                          className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                        />
                      </div>
                    </>
                  )}
                  <div className="flex justify-end">
                    {components.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setComponents((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" className="px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
              Save Active BOM Version
            </button>
          </div>
        </form>
      )}

      {/* Existing BOMs */}
      <div className="space-y-3">
        {boms.map((b) => (
          <div key={b.id} className={`bg-white border border-slate-200 rounded-xl p-5 ${b.is_active === 0 ? 'opacity-60' : ''}`}>
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <span className="font-display text-sm font-semibold text-slate-900">{b.product_name}</span>
                <span className="text-slate-400 mx-2">·</span>
                <span className="text-xs font-medium text-slate-700">{b.name} (v{b.version})</span>
              </div>
              <div className="text-xs font-mono text-slate-600">
                Labour: {formatKes(b.standard_labour_cost_kes)} · Overhead: {formatKes(b.standard_overhead_kes)} ·{' '}
                <span className={b.is_active === 1 ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
                  {b.is_active === 1 ? 'ACTIVE' : 'ARCHIVED'}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-3 text-xs">
              {b.components.map((c) => (
                <div key={c.id} className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                  {c.component_type === 'TIMBER' ? (
                    <>
                      <div className="font-medium text-slate-900">
                        {c.species_name} {c.dimension_label}
                      </div>
                      <div className="text-slate-600 font-mono mt-0.5">
                        {c.pieces_per_unit} pcs × {c.cut_length_ft} ft ({c.total_linear_ft_per_unit} ft/unit) · {c.material_name}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="font-medium text-slate-900">{c.material_name}</div>
                      <div className="text-slate-600 font-mono mt-0.5">
                        {c.quantity_per_unit} {c.unit_label} @ {formatKes(c.estimated_unit_cost_kes)}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
