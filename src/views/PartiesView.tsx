import React, { useEffect, useState } from 'react';
import { Banknote, Plus } from 'lucide-react';
import { apiFetch, formatKes } from '../lib/api.ts';
import type { Customer, Supplier } from '../types/erp.ts';

export function PartiesView({ mode }: { mode: 'suppliers' | 'customers' }) {
  const isSupplier = mode === 'suppliers';
  const [rows, setRows] = useState<Array<Supplier | Customer>>([]);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [form, setForm] = useState({
    name: '',
    contactPerson: '',
    phone: '',
    email: '',
    location: '',
    kraPin: '',
    creditLimitKes: '50000',
    notes: '',
  });

  const [payParty, setPayParty] = useState<{ id: number; name: string; balance: number } | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState('M-Pesa');
  const [payNotes, setPayNotes] = useState('');

  const load = async () => {
    try {
      const data = await apiFetch<Array<Supplier | Customer>>(isSupplier ? '/api/suppliers' : '/api/customers');
      setRows(data);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  useEffect(() => {
    void load();
  }, [mode]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const payload = isSupplier
        ? {
            name: form.name,
            contactPerson: form.contactPerson,
            phone: form.phone,
            email: form.email,
            location: form.location,
            kraPin: form.kraPin,
            notes: form.notes,
          }
        : {
            name: form.name,
            phone: form.phone,
            email: form.email,
            address: form.location,
            kraPin: form.kraPin,
            creditLimitKes: Number(form.creditLimitKes || 0),
            notes: form.notes,
          };
      await apiFetch(isSupplier ? '/api/suppliers' : '/api/customers', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setForm({
        name: '',
        contactPerson: '',
        phone: '',
        email: '',
        location: '',
        kraPin: '',
        creditLimitKes: '50000',
        notes: '',
      });
      setSuccess(`${isSupplier ? 'Supplier' : 'Customer'} added.`);
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handlePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payParty) return;
    setError('');
    setSuccess('');
    try {
      await apiFetch(`/${isSupplier ? 'api/suppliers' : 'api/customers'}/${payParty.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountKes: Number(payAmount),
          paymentMethod: payMethod,
          notes: payNotes,
        }),
      });
      setPayParty(null);
      setPayAmount('');
      setPayNotes('');
      setSuccess('Payment recorded and balance updated.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const filtered = rows.filter(
    (r) =>
      r.name.toLowerCase().includes(search.toLowerCase()) ||
      r.phone.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">{error}</div>}
      {success && <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-800">{success}</div>}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <form onSubmit={handleSave} className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="font-display text-base font-semibold text-slate-900">
            {isSupplier ? 'Register Timber Supplier' : 'Register Customer'}
          </h3>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Business / Full Name</label>
            <input
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={isSupplier ? 'e.g. Eldoret Sawmills Ltd' : 'e.g. Westlands Interiors'}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          {isSupplier && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contact Person</label>
              <input
                value={form.contactPerson}
                onChange={(e) => setForm({ ...form, contactPerson: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
              <input
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+254 7..."
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">KRA PIN</label>
              <input
                value={form.kraPin}
                onChange={(e) => setForm({ ...form, kraPin: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                {isSupplier ? 'Location' : 'Address'}
              </label>
              <input
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            {!isSupplier && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Credit Limit (KES)</label>
                <input
                  type="number"
                  min="0"
                  value={form.creditLimitKes}
                  onChange={(e) => setForm({ ...form, creditLimitKes: e.target.value })}
                  className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
            <input
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-4 bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium rounded-lg cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{isSupplier ? 'Save Supplier' : 'Save Customer'}</span>
          </button>
        </form>

        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {isSupplier ? 'Supplier Accounts & Payables' : 'Customer Accounts & Receivables'}
            </h3>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or phone..."
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg w-56"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-500 border-b border-slate-200">
                  <th className="py-2 font-medium">Name</th>
                  <th className="py-2 font-medium">Phone &amp; Location</th>
                  {!isSupplier && <th className="py-2 font-medium text-right">Credit Limit</th>}
                  <th className="py-2 font-medium text-right">
                    {isSupplier ? 'Balance Owed' : 'Receivable'}
                  </th>
                  <th className="py-2 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="py-2.5 pr-2">
                      <div className="font-medium text-slate-900">{r.name}</div>
                      <div className="text-slate-500">{r.kra_pin || r.notes || '—'}</div>
                    </td>
                    <td className="py-2.5 pr-2 text-slate-700">
                      <div>{r.phone || '—'}</div>
                      <div className="text-slate-500">
                        {'location' in r ? r.location : r.address}
                      </div>
                    </td>
                    {!isSupplier && (
                      <td className="py-2.5 text-right font-mono tabular-nums text-slate-600">
                        {formatKes((r as Customer).credit_limit_kes)}
                      </td>
                    )}
                    <td className={`py-2.5 text-right font-mono tabular-nums font-medium ${r.balance_kes > 0 ? 'text-amber-700' : 'text-slate-800'}`}>
                      {formatKes(r.balance_kes)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        onClick={() => {
                          setPayParty({ id: r.id, name: r.name, balance: r.balance_kes });
                          setPayAmount(r.balance_kes > 0 ? String(r.balance_kes) : '');
                        }}
                        className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium cursor-pointer"
                      >
                        <Banknote className="w-3.5 h-3.5" />
                        <span>Record Payment</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filtered.length === 0 && (
              <p className="text-sm text-slate-500 py-8 text-center">No matching accounts found.</p>
            )}
          </div>
        </div>
      </div>

      {payParty && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 flex items-center justify-center p-4">
          <form onSubmit={handlePayment} className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              {isSupplier ? 'Pay Supplier' : 'Receive Customer Payment'}: {payParty.name}
            </h3>
            <div className="text-xs text-slate-600 font-mono">
              Current Balance: {formatKes(payParty.balance)}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (KES)</label>
              <input
                type="number"
                step="0.01"
                min="1"
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="M-Pesa">M-Pesa</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="Cheque">Cheque</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Notes / M-Pesa Ref</label>
              <input
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="e.g. M-Pesa confirmation code"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayParty(null)}
                className="px-4 py-2 text-sm text-slate-700 border border-slate-300 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-sm font-medium bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg cursor-pointer"
              >
                Confirm Payment
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
