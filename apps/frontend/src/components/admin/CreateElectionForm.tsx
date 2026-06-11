'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiRequest, ApiClientError } from '@/lib/api';

const createElectionSchema = z.object({
  title: z.string().min(3, 'Title must be at least 3 characters'),
  description: z.string().min(10, 'Description must be at least 10 characters'),
  category: z.enum(['National', 'State', 'Local']),
  start_time: z.string(),
  end_time: z.string(),
  state: z.string().optional(),
  district: z.string().optional(),
  municipality: z.string().optional(),
  village: z.string().optional(),
  ward: z.string().optional(),
  constituency: z.string().optional(),
});

type CreateElectionData = z.infer<typeof createElectionSchema>;

export function CreateElectionForm() {
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const {
    register,
    handleSubmit,
    formState: { errors },
    watch,
  } = useForm<CreateElectionData>({
    resolver: zodResolver(createElectionSchema),
  });

  const category = watch('category');

  const onSubmit = async (data: CreateElectionData) => {
    setIsLoading(true);
    setError(null);

    try {
      const response = await apiRequest<{ id: string; message: string }>('/admin/elections', {
        method: 'POST',
        body: data,
      });

      router.push(`/admin/elections/${response.id}`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message || 'Failed to create election');
      } else {
        setError('An error occurred');
      }
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <Label htmlFor="title">Election Title</Label>
          <Input
            {...register('title')}
            id="title"
            placeholder="e.g., General Elections 2024"
            disabled={isLoading}
          />
          {errors.title && <p className="text-sm text-destructive mt-1">{errors.title.message}</p>}
        </div>

        <div>
          <Label htmlFor="category">Category</Label>
          <select
            {...register('category')}
            id="category"
            className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary"
            disabled={isLoading}
          >
            <option value="">Select category</option>
            <option value="National">National</option>
            <option value="State">State</option>
            <option value="Local">Local</option>
          </select>
          {errors.category && <p className="text-sm text-destructive mt-1">{errors.category.message}</p>}
        </div>
      </div>

      <div>
        <Label htmlFor="description">Description</Label>
        <textarea
          {...register('description')}
          id="description"
          placeholder="Provide details about this election..."
          rows={4}
          className="w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-primary"
          disabled={isLoading}
        />
        {errors.description && (
          <p className="text-sm text-destructive mt-1">{errors.description.message}</p>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <Label htmlFor="start_time">Start Date & Time</Label>
          <Input
            {...register('start_time')}
            id="start_time"
            type="datetime-local"
            disabled={isLoading}
          />
          {errors.start_time && (
            <p className="text-sm text-destructive mt-1">{errors.start_time.message}</p>
          )}
        </div>

        <div>
          <Label htmlFor="end_time">End Date & Time</Label>
          <Input
            {...register('end_time')}
            id="end_time"
            type="datetime-local"
            disabled={isLoading}
          />
          {errors.end_time && <p className="text-sm text-destructive mt-1">{errors.end_time.message}</p>}
        </div>
      </div>

      {/* Location fields based on category */}
      {category && (
        <div className="bg-blue-50 border border-blue-200 p-4 rounded-lg">
          <h3 className="font-semibold text-gray-900 mb-4">Location Criteria</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {category === 'National' && (
              <p className="text-sm text-gray-600 col-span-2">National elections don&apos;t require location filters</p>
            )}
            {category === 'State' && (
              <>
                <div>
                  <Label htmlFor="state">State</Label>
                  <Input {...register('state')} id="state" placeholder="e.g., Maharashtra" disabled={isLoading} />
                </div>
                <div>
                  <Label htmlFor="district">District (optional)</Label>
                  <Input {...register('district')} id="district" placeholder="e.g., Mumbai" disabled={isLoading} />
                </div>
              </>
            )}
            {category === 'Local' && (
              <>
                <div>
                  <Label htmlFor="municipality">Municipality</Label>
                  <Input {...register('municipality')} id="municipality" disabled={isLoading} />
                </div>
                <div>
                  <Label htmlFor="constituency">Constituency</Label>
                  <Input {...register('constituency')} id="constituency" disabled={isLoading} />
                </div>
                <div>
                  <Label htmlFor="ward">Ward (optional)</Label>
                  <Input {...register('ward')} id="ward" disabled={isLoading} />
                </div>
                <div>
                  <Label htmlFor="village">Village (optional)</Label>
                  <Input {...register('village')} id="village" disabled={isLoading} />
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 bg-destructive/10 border border-destructive text-destructive rounded-md text-sm">
          {error}
        </div>
      )}

      <div className="flex gap-4">
        <Button type="submit" disabled={isLoading} className="flex-1">
          {isLoading ? 'Creating...' : 'Create Election'}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => window.history.back()}
          disabled={isLoading}
          className="flex-1"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
