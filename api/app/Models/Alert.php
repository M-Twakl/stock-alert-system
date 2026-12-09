<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Alert extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'user_id', 'symbol', 'target_price', 'direction', 'status', 'created_at', 'triggered_at',
    ];

    protected $casts = [
        'user_id' => 'integer',
        'target_price' => 'float',
        'created_at' => 'datetime',
        'triggered_at' => 'datetime',
    ];
}
