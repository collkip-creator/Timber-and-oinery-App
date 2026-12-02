import React, { useEffect, useState } from 'react';
import { Plus, Power } from 'lucide-react';
import { apiFetch, formatKes } from '../lib/api.ts';
import type { TimberCatalogueItem, TimberDimension, TimberSpecies } from '../types/erp.ts';

export function TimberCatalogueView({ canManage }: { canManage: boolean }) {
  const [species, setSpecies] = useState<TimberSpecies[]>([]);
  const [dimensions, setDimensions] = useState<TimberDimension[]>([]);
  const [catalogue, setCatalogue] = useState<TimberCatalogueItem[]>([]);
  const [tab, setTab] = useState<'items' | 'species' | 'dimensions'>('items');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Form states
  const [editingId, setEditingId] = useState<number | null>(null);
  const [itemForm, setItemForm] = useState({
    productCode: '',
    name: '',
    speciesId: '',
    dimensionId: '',
    defaultLengthFt: '12',
    unitOfMeasure: 'Linear Foot',
    defaultPurchaseCostPerFt: '75',
    defaultSellingPricePerFt: '120',
    minSellingPricePerFt: '100',
    description: '',
  });

  const [speciesForm, setSpeciesForm] = useState({ name: '', code: '', origin: '', description: '' });
  const [dimForm, setDimForm] = useState({ widthIn: '2', thicknessIn: '2', label: '', altDescription: '' });

  const load = async () => {
    try {
      const res = await apiFetch<{
        species: TimberSpecies[];
        dimensions: TimberDimension[];
        catalogue: TimberCatalogueItem[];
      }>('/api/catalogue');
      setSpecies(res.species);
      setDimensions(res.dimensions);
      setCatalogue(res.catalogue);
      if (!itemForm.speciesId && res.species.length > 0) {
        setItemForm((f) => ({ ...f, speciesId: String(res.species[0].id) }));
      }
      if (!itemForm.dimensionId && res.dimensions.length > 0) {
        setItemForm((f) => ({ ...f, dimensionId: String(res.dimensions[0].id) }));
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const payload = {
        productCode: itemForm.productCode,
        name: itemForm.name,
        speciesId: Number(itemForm.speciesId),
        dimensionId: Number(itemForm.dimensionId),
        defaultLengthFt: Number(itemForm.defaultLengthFt),
        unitOfMeasure: itemForm.unitOfMeasure,
        defaultPurchaseCostPerFt: Number(itemForm.defaultPurchaseCostPerFt),
        defaultSellingPricePerFt: Number(itemForm.defaultSellingPricePerFt),
        minSellingPricePerFt: Number(itemForm.minSellingPricePerFt),
        description: itemForm.description,
      };
      if (editingId) {
        await apiFetch(`/api/catalogue/items/${editingId}`, { method: 'PUT', body: JSON.stringify(payload) });
        setSuccess('Timber catalogue item updated.');
      } else {
        await apiFetch('/api/catalogue/items', { method: 'POST', body: JSON.stringify(payload) });
        setSuccess('Timber catalogue entry created.');
      }
      setEditingId(null);
      setItemForm((f) => ({ ...f, productCode: '', name: '', description: '' }));
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleEditItem = (item: TimberCatalogueItem) => {
    setEditingId(item.id);
    setItemForm({
      productCode: item.product_code,
      name: item.name,
      speciesId: String(item.species_id),
      dimensionId: String(item.dimension_id),
      defaultLengthFt: String(item.default_length_ft),
      unitOfMeasure: item.unit_of_measure,
      defaultPurchaseCostPerFt: String(item.default_purchase_cost_per_ft),
      defaultSellingPricePerFt: String(item.default_selling_price_per_ft),
      minSellingPricePerFt: String(item.min_selling_price_per_ft),
      description: item.description,
    });
  };

  const handleToggleItem = async (item: TimberCatalogueItem) => {
    setError('');
    try {
      await apiFetch(`/api/catalogue/items/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          productCode: item.product_code,
          name: item.name,
          speciesId: item.species_id,
          dimensionId: item.dimension_id,
          defaultLengthFt: item.default_length_ft,
          unitOfMeasure: item.unit_of_measure,
          defaultPurchaseCostPerFt: item.default_purchase_cost_per_ft,
          defaultSellingPricePerFt: item.default_selling_price_per_ft,
          minSellingPricePerFt: item.min_selling_price_per_ft,
          description: item.description,
          isActive: item.is_active !== 1,
        }),
      });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreateSpecies = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/catalogue/species', { method: 'POST', body: JSON.stringify(speciesForm) });
      setSpeciesForm({ name: '', code: '', origin: '', description: '' });
      setSuccess('Timber species added.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreateDimension = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await apiFetch('/api/catalogue/dimensions', {
        method: 'POST',
        body: JSON.stringify({
          widthIn: Number(dimForm.widthIn),
          thicknessIn: Number(dimForm.thicknessIn),
          label: dimForm.label || `${dimForm.widthIn} × ${dimForm.thicknessIn}`,
          altDescription: dimForm.altDescription,
        }),
      });
      setDimForm({ widthIn: '2', thicknessIn: '2', label: '', altDescription: '' });
      setSuccess('Cross-sectional dimension added.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            onClick={() => setTab('items')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              tab === 'items' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Timber Catalogue &amp; Pricing ({catalogue.length})
          </button>
          <button
            onClick={() => setTab('species')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              tab === 'species' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Species ({species.length})
          </button>
          <button
            onClick={() => setTab('dimensions')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
              tab === 'dimensions' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Dimensions ({dimensions.length})
          </button>
        </div>
      </div>

      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      {tab === 'items' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {canManage && (
            <form onSubmit={handleSaveItem} className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3.5">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {editingId ? 'Edit Timber Catalogue Entry' : 'New Timber Catalogue Entry'}
              </h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Product Code</label>
                  <input
                    required
                    value={itemForm.productCode}
                    onChange={(e) => setItemForm({ ...itemForm, productCode: e.target.value })}
                    placeholder="TMB-CYP-22"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Default Length (ft)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="1"
                    required
                    value={itemForm.defaultLengthFt}
                    onChange={(e) => setItemForm({ ...itemForm, defaultLengthFt: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Timber Name</label>
                <input
                  required
                  value={itemForm.name}
                  onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                  placeholder="Cypress 2 × 2 Standard"
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Species</label>
                  <select
                    value={itemForm.speciesId}
                    onChange={(e) => setItemForm({ ...itemForm, speciesId: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {species.filter((s) => s.is_active === 1).map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cross-Section</label>
                  <select
                    value={itemForm.dimensionId}
                    onChange={(e) => setItemForm({ ...itemForm, dimensionId: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    {dimensions.filter((d) => d.is_active === 1).map((d) => (
                      <option key={d.id} value={d.id}>{d.label} ({d.width_in}" × {d.thickness_in}")</option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cost / ft</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={itemForm.defaultPurchaseCostPerFt}
                    onChange={(e) => setItemForm({ ...itemForm, defaultPurchaseCostPerFt: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Sell / ft</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={itemForm.defaultSellingPricePerFt}
                    onChange={(e) => setItemForm({ ...itemForm, defaultSellingPricePerFt: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Min / ft</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={itemForm.minSellingPricePerFt}
                    onChange={(e) => setItemForm({ ...itemForm, minSellingPricePerFt: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  value={itemForm.description}
                  onChange={(e) => setItemForm({ ...itemForm, description: e.target.value })}
                  placeholder="Optional grading or seasoning notes"
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex gap-2 pt-1">
                <button
                  type="submit"
                  className="flex-1 inline-flex items-center justify-center gap-1.5 py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{editingId ? 'Save Changes' : 'Add Timber Item'}</span>
                </button>
                {editingId && (
                  <button
                    type="button"
                    onClick={() => setEditingId(null)}
                    className="py-2 px-3 text-sm text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}

          <div className={`${canManage ? 'xl:col-span-8' : 'xl:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
            <h3 className="font-display text-base font-semibold text-slate-900 mb-3">
              Master Timber Pricing &amp; Specification Rules
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200">
                    <th className="py-2.5 font-medium">Code</th>
                    <th className="py-2.5 font-medium">Timber Item</th>
                    <th className="py-2.5 font-medium">Species / Dim</th>
                    <th className="py-2.5 font-medium text-right">Std Len</th>
                    <th className="py-2.5 font-medium text-right">Buy / ft</th>
                    <th className="py-2.5 font-medium text-right">Sell / ft</th>
                    <th className="py-2.5 font-medium text-right">Min / ft</th>
                    <th className="py-2.5 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {catalogue.map((c) => (
                    <tr key={c.id} className={c.is_active === 0 ? 'opacity-50' : 'hover:bg-slate-50'}>
                      <td className="py-2.5 pr-2 font-mono text-slate-700">{c.product_code}</td>
                      <td className="py-2.5 pr-2">
                        <div className="font-medium text-slate-900">{c.name}</div>
                        {c.description && <div className="text-slate-500">{c.description}</div>}
                      </td>
                      <td className="py-2.5 pr-2 text-slate-700">
                        {c.species_name} · {c.dimension_label}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{c.default_length_ft} ft</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{formatKes(c.default_purchase_cost_per_ft)}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-medium text-slate-900">
                        {formatKes(c.default_selling_price_per_ft)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatKes(c.min_selling_price_per_ft)}
                      </td>
                      <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                        {canManage && (
                          <>
                            <button
                              onClick={() => handleEditItem(c)}
                              className="text-emerald-700 hover:underline font-medium cursor-pointer"
                            >
                              Edit
                            </button>
                            <button
                              onClick={() => handleToggleItem(c)}
                              className="text-slate-500 hover:text-slate-900 cursor-pointer"
                              title={c.is_active === 1 ? 'Deactivate' : 'Activate'}
                            >
                              <Power className="w-3.5 h-3.5 inline" />
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {catalogue.length === 0 && (
                <p className="text-sm text-slate-500 py-8 text-center">No timber catalogue entries configured yet.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {tab === 'species' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {canManage && (
            <form onSubmit={handleCreateSpecies} className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Add Timber Species</h3>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Species Name</label>
                <input
                  required
                  value={speciesForm.name}
                  onChange={(e) => setSpeciesForm({ ...speciesForm, name: e.target.value })}
                  placeholder="e.g. Camphor"
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Code</label>
                  <input
                    required
                    value={speciesForm.code}
                    onChange={(e) => setSpeciesForm({ ...speciesForm, code: e.target.value })}
                    placeholder="CAM"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Origin</label>
                  <input
                    value={speciesForm.origin}
                    onChange={(e) => setSpeciesForm({ ...speciesForm, origin: e.target.value })}
                    placeholder="Mt. Kenya"
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  value={speciesForm.description}
                  onChange={(e) => setSpeciesForm({ ...speciesForm, description: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <button type="submit" className="w-full py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
                Add Species
              </button>
            </form>
          )}
          <div className={`${canManage ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2">Code</th>
                  <th className="py-2">Species</th>
                  <th className="py-2">Origin</th>
                  <th className="py-2">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {species.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 font-mono text-slate-700">{s.code}</td>
                    <td className="py-2.5 font-medium text-slate-900">{s.name}</td>
                    <td className="py-2.5 text-slate-600">{s.origin || '—'}</td>
                    <td className="py-2.5 text-slate-600">{s.is_active === 1 ? 'Active' : 'Inactive'}</td>
                    <td className="py-2.5 text-right">
                      {canManage && (
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/catalogue/species/${s.id}/status`, {
                              method: 'PATCH',
                              body: JSON.stringify({ isActive: s.is_active !== 1 }),
                            });
                            await load();
                          }}
                          className="text-emerald-700 hover:underline cursor-pointer"
                        >
                          {s.is_active === 1 ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'dimensions' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {canManage && (
            <form onSubmit={handleCreateDimension} className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="font-display text-base font-semibold text-slate-900">Add Cross-Sectional Dimension</h3>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Width (inches)</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0.5"
                    required
                    value={dimForm.widthIn}
                    onChange={(e) => setDimForm({ ...dimForm, widthIn: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Thickness (inches)</label>
                  <input
                    type="number"
                    step="0.25"
                    min="0.25"
                    required
                    value={dimForm.thicknessIn}
                    onChange={(e) => setDimForm({ ...dimForm, thicknessIn: e.target.value })}
                    className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Display Label</label>
                <input
                  value={dimForm.label}
                  onChange={(e) => setDimForm({ ...dimForm, label: e.target.value })}
                  placeholder={`${dimForm.widthIn} × ${dimForm.thicknessIn}`}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Alternative Metric / Notes</label>
                <input
                  value={dimForm.altDescription}
                  onChange={(e) => setDimForm({ ...dimForm, altDescription: e.target.value })}
                  placeholder="e.g. 200mm × 25mm Fascia Board"
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <button type="submit" className="w-full py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer">
                Add Dimension
              </button>
            </form>
          )}
          <div className={`${canManage ? 'lg:col-span-8' : 'lg:col-span-12'} bg-white border border-slate-200 rounded-xl p-5`}>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2">Label</th>
                  <th className="py-2">Width × Thickness</th>
                  <th className="py-2">Alternative Description</th>
                  <th className="py-2">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {dimensions.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2.5 font-medium text-slate-900">{d.label}</td>
                    <td className="py-2.5 font-mono text-slate-700">{d.width_in}" × {d.thickness_in}"</td>
                    <td className="py-2.5 text-slate-600">{d.alt_description || '—'}</td>
                    <td className="py-2.5 text-slate-600">{d.is_active === 1 ? 'Active' : 'Inactive'}</td>
                    <td className="py-2.5 text-right">
                      {canManage && (
                        <button
                          onClick={async () => {
                            await apiFetch(`/api/catalogue/dimensions/${d.id}/status`, {
                              method: 'PATCH',
                              body: JSON.stringify({ isActive: d.is_active !== 1 }),
                            });
                            await load();
                          }}
                          className="text-emerald-700 hover:underline cursor-pointer"
                        >
                          {d.is_active === 1 ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
