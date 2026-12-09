<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Notification extends Model
{
    public $timestamps = false;

    protected $fillable = [
        'alert_id', 'user_id', 'symbol', 'direction', 'target_price',
        'trigger_price', 'price_ts_ms', 'latency_ms', 'created_at',
    ];

    protected $casts = [
        'alert_id' => 'integer',
        'user_id' => 'integer',
        'target_price' => 'float',
        'trigger_price' => 'float',
        'price_ts_ms' => 'integer',
        'latency_ms' => 'integer',
        'created_at' => 'datetime',
    ];
}
