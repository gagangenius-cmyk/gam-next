'use client';

import { SearchableSelect } from '@/components/ui/searchable-select';
import { useState, useMemo } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery, useInvalidateApi, apiSend, withParams, errorMessage, usePageReset } from '@/lib/apiQuery';
import { useDebounce } from '@/hooks/useDebounce';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useSortableData } from '@/components/ui/sortable-th';
import { RecordCard, RecordList, SortButtonRow } from '@/components/shared/ResponsiveRecordList';
import type { CrmCountryProces } from '@/models/CrmCountryProces';
import type { CrmCountryProcesAttributes } from '@/models/CrmCountryProces';
import { useBulkSelection } from '@/hooks/useBulkSelection';
import BulkActionBar from '@/components/admin/BulkActionBar';
import { useAuth } from '@/contexts/AuthContext';
import { isCeo } from '@/lib/roleChecks';
import { Eye, Pencil, Trash2 } from 'lucide-react';

export default function CountriesManagement() {
  const { user } = useAuth();
  const canDelete = isCeo(user as any);
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearch = useDebounce(searchTerm, 500);
  const [selectedCountry, setSelectedCountry] = useState<CrmCountryProcesAttributes | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const limit = 10;
  const [filters, setFilters] = useState({
    status: ''
  });
  const [page, setPage] = usePageReset([debouncedSearch, filters.status]);

  const countriesQuery = useApiQuery<{ data: CrmCountryProcesAttributes[]; pagination: { page: number; limit: number; total: number; totalPages: number } }>(
    withParams('/api/admin/countries', { page, limit, search: debouncedSearch, status: filters.status }),
    { keepPrevious: true },
  );
  const countries = useMemo(() => countriesQuery.data?.data ?? [], [countriesQuery.data]);
  const pagination = { page, limit, total: countriesQuery.data?.pagination.total ?? 0, totalPages: countriesQuery.data?.pagination.totalPages ?? 0 };
  const loading = countriesQuery.isPending;
  const { sorted: sortedCountries, sortKey: countrySortKey, sortDirection: countrySortDirection, toggleSort: toggleCountrySort } = useSortableData(
    countries,
    {
      name: (c) => c.name,
      subCountries: (c) => c.sub_counteries,
      status: (c) => c.status,
    },
  );
  const { selectedIds, toggleOne, toggleAll, clear, isSelected, allSelected } = useBulkSelection(countries);
  const invalidate = useInvalidateApi();
  const refresh = () => invalidate('/api/admin/countries');

  const handleViewCountry = (country: CrmCountryProcesAttributes) => {
    setSelectedCountry(country);
    setShowModal(true);
  };

  const handleEditCountry = (country: CrmCountryProcesAttributes) => {
    setSelectedCountry(country);
    setShowEditModal(true);
  };

  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiSend(`/api/admin/countries?id=${id}`, 'DELETE'),
    onSuccess: refresh,
    onError: (error) => window.toast.error('Error deleting country: ' + errorMessage(error)),
  });

  const handleDeleteCountry = (id: number) => {
    if (!confirm('Are you sure you want to delete this country? This may affect associated branches and fees.')) {
      return;
    }
    deleteMutation.mutate(id);
  };

  const saveMutation = useMutation({
    mutationFn: (countryData: Partial<CrmCountryProcesAttributes>) =>
      countryData.id
        ? apiSend('/api/admin/countries', 'PUT', countryData)
        : apiSend('/api/admin/countries', 'POST', countryData),
    onSuccess: (_data, countryData) => {
      if (countryData.id) {
        setShowEditModal(false);
        setSelectedCountry(null);
      } else {
        setShowAddModal(false);
      }
      refresh();
    },
    onError: (error, countryData) =>
      window.toast.error(`Error ${countryData.id ? 'updating' : 'adding'} country: ` + errorMessage(error)),
  });

  const handleAddCountry = (countryData: Partial<CrmCountryProcesAttributes>) => {
    saveMutation.mutate(countryData);
  };

  const handleUpdateCountry = (countryData: Partial<CrmCountryProcesAttributes>) => {
    if (!selectedCountry) return;
    saveMutation.mutate({ id: selectedCountry.id, ...countryData });
  };

  const bulkMutation = useMutation({
    mutationFn: ({ ids, status }: { ids: number[]; status?: 0 | 1 }) =>
      Promise.allSettled(ids.map((id) =>
        status === undefined
          ? apiSend(`/api/admin/countries?id=${id}`, 'DELETE')
          : apiSend('/api/admin/countries', 'PUT', { id, status }),
      )),
    onSettled: () => {
      clear();
      refresh();
    },
  });
  const bulkBusy = bulkMutation.isPending;
  const setBulkStatus = (status: 0 | 1) => bulkMutation.mutate({ ids: [...selectedIds], status });
  const handleBulkDelete = () => bulkMutation.mutate({ ids: [...selectedIds] });

  const getStatusColor = (status: number) => {
    return status === 1 ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800';
  };

  if (loading) {
    return <PageSkeleton variant="table" label="Loading countries" />;
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Countries Management</h1>
          <p className="text-gray-600 mt-2">Manage and track all countries</p>
        </div>
        <button 
          onClick={() => setShowAddModal(true)}
          className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors"
        >
          Add New Country
        </button>
      </div>

      {/* Search and Filters */}
      <div className="bg-white rounded-lg shadow p-6">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <input
              type="text"
              placeholder="Search countries by name..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>
          <SearchableSelect 
            value={filters.status}
            onChange={(e) => setFilters(prev => ({ ...prev, status: e.target.value }))}
            className="px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
          >
            <option value="">All Status</option>
            <option value="1">Active</option>
            <option value="0">Inactive</option>
          </SearchableSelect>
        </div>
      </div>

      {/* Countries Table */}
      <div className="bg-white rounded-lg shadow p-4">
        <div className="mb-3 flex items-center gap-2 text-sm text-gray-600">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={(e) => toggleAll(e.target.checked)}
            className="rounded border-gray-300 text-blue-600 focus:ring-blue-500"
          />
          Select all
        </div>
        <SortButtonRow
          options={[
            ['name', 'Country Name'],
            ['subCountries', 'Sub Countries'],
            ['status', 'Status'],
          ] as const}
          activeKey={countrySortKey}
          direction={countrySortDirection}
          onSort={toggleCountrySort}
        />
        <RecordList isEmpty={false}>
          {sortedCountries.map((country: CrmCountryProcesAttributes) => (
            <RecordCard
              key={country.id}
              avatar={
                <input
                  type="checkbox"
                  checked={isSelected(country.id)}
                  onChange={(e) => toggleOne(country.id, e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
              }
              avatarColorClass="from-gray-100 to-gray-100"
              title={<span className="min-w-0 break-words text-base font-bold text-gray-950">{country.name}</span>}
              titleBadges={
                <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${getStatusColor(country.status)}`}>
                  {country.status === 1 ? 'Active' : 'Inactive'}
                </span>
              }
              stats={[{ label: 'Sub Countries', value: country.sub_counteries }]}
              actions={[
                { key: 'view', icon: Eye, label: 'View', onClick: () => handleViewCountry(country) },
                { key: 'edit', icon: Pencil, label: 'Edit', onClick: () => handleEditCountry(country) },
                { key: 'delete', icon: Trash2, label: 'Delete', onClick: () => handleDeleteCountry(country.id), colorClass: 'bg-red-50 text-red-700 hover:bg-red-100', hidden: !canDelete },
              ]}
            />
          ))}
        </RecordList>
      </div>

      <BulkActionBar
        selectedCount={selectedIds.size}
        busy={bulkBusy}
        onActivate={() => setBulkStatus(1)}
        onDeactivate={() => setBulkStatus(0)}
        onDelete={handleBulkDelete}
        onClear={clear}
        entityLabel="country"
        deleteConfirmMessage={`Delete ${selectedIds.size} countr${selectedIds.size === 1 ? 'y' : 'ies'}? This may affect associated branches and fees. This cannot be undone.`}
      />

      {/* Pagination */}
      <div className="bg-white rounded-lg shadow p-4">
        <div className="flex items-center justify-between">
          <div className="text-sm text-gray-700">
            Showing {((pagination.page - 1) * pagination.limit) + 1} to{' '}
            {Math.min(pagination.page * pagination.limit, pagination.total)} of{' '}
            {pagination.total} results
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={pagination.page === 1}
              className="px-3 py-1 border border-gray-300 rounded-md text-sm disabled:opacity-50"
            >
              Previous
            </button>
            <span className="px-3 py-1 text-sm">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              onClick={() => setPage(p => Math.min(pagination.totalPages, p + 1))}
              disabled={pagination.page === pagination.totalPages}
              className="px-3 py-1 border border-gray-300 rounded-md text-sm disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      </div>

      {/* Country Details Modal */}
      {showModal && selectedCountry && (
        <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
          <div className="relative top-20 mx-auto p-5 border w-11/12 md:w-3/4 lg:w-2/3 shadow-lg rounded-lg bg-white max-h-screen overflow-y-auto">
            <div className="flex justify-between items-center pb-3">
              <h3 className="text-lg font-bold text-gray-900">Country Details</h3>
              <button
                onClick={() => setShowModal(false)}
                className="text-gray-400 hover:text-gray-600"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="mt-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <h4 className="font-semibold text-gray-700">Basic Information</h4>
                  <div className="mt-2 space-y-2">
                    <p><span className="font-medium">Country ID:</span> {selectedCountry.id}</p>
                    <p><span className="font-medium">Country Name:</span> {selectedCountry.name}</p>
                    <p><span className="font-medium">Sub Countries:</span> {selectedCountry.sub_counteries}</p>
                    <p><span className="font-medium">Status:</span> {selectedCountry.status === 1 ? 'Active' : 'Inactive'}</p>
                  </div>
                </div>
              </div>
            </div>
            <div className="mt-6 flex justify-end space-x-3">
              <button
                onClick={() => setShowModal(false)}
                className="px-4 py-2 bg-gray-300 text-gray-700 rounded-lg hover:bg-gray-400 transition-colors"
              >
                Close
              </button>
              <button 
                onClick={() => {
                  setShowModal(false);
                  handleEditCountry(selectedCountry);
                }}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
              >
                Edit Country
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Country Modal */}
      {showAddModal && (
        <CountryFormModal
          title="Add New Country"
          onSubmit={handleAddCountry}
          onClose={() => setShowAddModal(false)}
        />
      )}

      {/* Edit Country Modal */}
      {showEditModal && selectedCountry && (
        <CountryFormModal
          title="Edit Country"
          initialData={selectedCountry}
          onSubmit={handleUpdateCountry}
          onClose={() => {
            setShowEditModal(false);
            setSelectedCountry(null);
          }}
        />
      )}
    </div>
  );
}

// Country Form Modal Component
interface CountryFormModalProps {
  title: string;
  initialData?: CrmCountryProcesAttributes | null;
  onSubmit: (data: Partial<CrmCountryProcesAttributes>) => void;
  onClose: () => void;
}

function CountryFormModal({ title, initialData, onSubmit, onClose }: CountryFormModalProps) {
  const [formData, setFormData] = useState({
    name: initialData?.name || '',
    sub_counteries: initialData?.sub_counteries || 0,
    status: initialData?.status ?? 1,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit(formData);
  };

  return (
    <div className="fixed inset-0 bg-gray-600 bg-opacity-50 overflow-y-auto h-full w-full z-50">
      <div className="relative top-20 mx-auto p-5 border w-11/12 md:w-1/2 lg:w-1/3 shadow-lg rounded-lg bg-white max-h-screen overflow-y-auto">
        <div className="flex justify-between items-center pb-3">
          <h3 className="text-lg font-bold text-gray-900">{title}</h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <form onSubmit={handleSubmit} className="mt-4">
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-700">Country Name *</label>
              <input
                type="text"
                required
                value={formData.name}
                onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Sub Countries *</label>
              <input
                type="number"
                required
                min="0"
                value={formData.sub_counteries}
                onChange={(e) => setFormData(prev => ({ ...prev, sub_counteries: parseInt(e.target.value) || 0 }))}
                className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700">Status *</label>
              <SearchableSelect
                required
                value={formData.status}
                onChange={(e) => setFormData(prev => ({ ...prev, status: parseInt(e.target.value) }))}
                className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-blue-500 focus:border-blue-500"
              >
                <option value="1">Active</option>
                <option value="0">Inactive</option>
              </SearchableSelect>
            </div>
          </div>
          <div className="mt-6 flex justify-end space-x-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-gray-300 text-gray-700 rounded-lg hover:bg-gray-400 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
            >
              {initialData ? 'Update Country' : 'Add Country'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
