<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class BenchmarkRun extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'phase', 'scenario', 'mode', 'metric', 'value', 'unit', 'notes', 'created_at',
    ];

    protected $casts = [
        'value' => 'float',
        'created_at' => 'datetime',
    ];
}
